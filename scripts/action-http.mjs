// Optional loopback bridge. Each call owns its submitted journal; only the selector stays warm.
import { decodeJournal, encodeJournal } from '../src/journal.js';
import { createToolHost, TOOL_BUDGET } from '../src/tools.js';
import { createRouteSession, routeRequest, ROUTE_BUDGET } from '../src/route.js';
import { createNativeRouter } from './native-router.mjs';

export const ACTION_HTTP_BUDGET = Object.freeze({ maxBytes: 2_100_000, bodyMs: 5000 });
const failure = (status, message) => Object.assign(new Error(message), { status });
function body(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    const timer = setTimeout(() => finish(failure(408, 'Action upload timed out')), ACTION_HTTP_BUDGET.bodyMs);
    function finish(error, value) {
      clearTimeout(timer); req.off('data', data); req.off('end', end); req.off('aborted', aborted); req.off('error', aborted);
      error ? reject(error) : resolve(value);
    }
    function data(chunk) {
      size += chunk.length;
      if (size > ACTION_HTTP_BUDGET.maxBytes) { req.pause(); finish(failure(413, 'Action exceeds the upload budget')); }
      else chunks.push(chunk);
    }
    function end() {
      try { finish(null, JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size)))); }
      catch { finish(failure(400, 'Action must be UTF-8 JSON')); }
    }
    function aborted() { finish(failure(400, 'Action upload interrupted')); }
    req.on('data', data); req.once('end', end); req.once('aborted', aborted); req.once('error', aborted);
  });
}
export function actionHandler({ enabled = false, routerFactory = createNativeRouter, memory } = {}) {
  let router, busy = false, closed = false;
  function reply(res, status, value, req) {
    const content = JSON.stringify(value);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
      'Content-Length': Buffer.byteLength(content),
      ...(status === 200 ? {} : { Connection: 'close' }) });
    if (!req || req.complete) { res.end(content); return; }
    // Closing over unread upload bytes resets the socket, and the reset can reach the client before
    // this status. Send it now, discard the rest of the upload, then close.
    res.write(content);
    const timer = setTimeout(() => req.socket.destroy(), ACTION_HTTP_BUDGET.bodyMs);
    res.once('close', () => clearTimeout(timer));
    req.once('end', () => res.end()).resume();
  }
  return {
    async handle(req, res, operation = 'action') {
      let ownsSlot = false;
      try {
        if (!enabled || closed) throw failure(503, 'Local router unavailable. Start the host with --router after building its C body.');
        if (req.method !== 'POST') throw failure(405, 'Actions require POST');
        const host = `127.0.0.1:${req.socket.localPort}`;
        if (req.headers.host !== host || req.headers.origin !== `http://${host}`)
          throw failure(403, 'Actions require the local field origin');
        if (req.headers['content-type'] !== 'application/json') throw failure(415, 'Actions require application/json');
        if (busy) throw failure(429, 'Another action is in flight');
        if (Number(req.headers['content-length']) > ACTION_HTTP_BUDGET.maxBytes)
          throw failure(413, 'Action exceeds the upload budget');
        busy = true; ownsSlot = true;
        const input = await body(req);
        if (operation !== 'action' && !memory)
          throw failure(503, 'Action memory is disabled. Start the host with --router --memory DIRECTORY.');
        if (operation === 'recall') {
          const saved = await memory.recall(input);
          reply(res, 200, { format: 'lalo/action-recall', version: 1, ...saved });
          return;
        }
        const field = operation === 'compare' ? 'arguments' : 'request';
        if (!input || typeof input !== 'object' || Array.isArray(input)
          || Object.keys(input).length !== 2 || !Object.hasOwn(input, 'journal') || !Object.hasOwn(input, field))
          throw failure(400, `Expected journal and ${field}`);
        const request = operation === 'action' ? routeRequest(input.request) : null;
        const ledger = decodeJournal(JSON.stringify(input.journal), TOOL_BUDGET);
        if (operation === 'compare') {
          const host = createToolHost(ledger, { recall: memory.recall });
          reply(res, 200, await host.call('lalo_compare_reading', input.arguments));
          return;
        }
        const hostSession = createToolHost(ledger);
        if (closed || res.destroyed) throw failure(503, 'Action connection closed');
        router ||= Promise.resolve().then(routerFactory);
        const trace = await createRouteSession(hostSession, await router).call(request);
        if (Buffer.byteLength(JSON.stringify(trace)) > ROUTE_BUDGET.maxTraceBytes)
          throw failure(500, 'Action exceeds the response budget');
        if (memory) {
          try { trace.memory = await memory.append(trace, encodeJournal(ledger)); }
          catch (error) {
            // Execution already happened. A save failure must never disguise or repeat it.
            trace.memory = { state: 'failed', code: error.code || 'MEMORY_IO', message: String(error.message).slice(0, 400) };
          }
        }
        reply(res, 200, trace);
      } catch (error) {
        if (!res.destroyed) reply(res, error.status || 400, { error: String(error.message).slice(0, 400) }, req);
      } finally { if (ownsSlot) busy = false; }
    },
    async close() { closed = true; if (router) await (await router).close(); },
  };
}
