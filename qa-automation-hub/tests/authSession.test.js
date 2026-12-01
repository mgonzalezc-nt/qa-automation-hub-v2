const test = require('node:test');
const assert = require('node:assert/strict');
const { getSessionTtlMs } = require('../auth');

test('uses the standard session duration unless rememberMe is explicitly enabled', () => {
  assert.equal(getSessionTtlMs(false), 8 * 60 * 60 * 1000);
  assert.equal(getSessionTtlMs(undefined), 8 * 60 * 60 * 1000);
  assert.equal(getSessionTtlMs('true'), 8 * 60 * 60 * 1000);
});

test('extends remembered sessions to 30 days', () => {
  assert.equal(getSessionTtlMs(true), 30 * 24 * 60 * 60 * 1000);
});
