import test from 'node:test';
import assert from 'node:assert/strict';
import { amlMissing } from './aml.js';

// The gate stays red without JANUS.CALENDAR. This test names the cause once;
// the tests that need the calendar report the same reason as skipped.
test('deps/aml supplies JANUS.CALENDAR to the gate', () => {
  assert.equal(amlMissing, false, amlMissing || undefined);
});
