// JANUS.CALENDAR lives in the deps/aml submodule. Tests that read through it
// skip with this reason when it is absent; aml-dependency.test.js fails once.
import { existsSync } from 'node:fs';

const entry = new URL('../deps/aml/janus/calendar_browser.mjs', import.meta.url);

export const amlMissing = existsSync(entry)
  ? false
  : 'deps/aml is not initialized; run: git submodule update --init deps/aml';
