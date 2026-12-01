const test = require('node:test');
const assert = require('node:assert/strict');
const { MAX_AUTOMATION_RUNTIME_MS, recoverStaleAutomationRuns } = require('../automationState');

test('keeps recent automation runs in RUNNING state', () => {
  const state = {
    current: { status: 'RUNNING', lastRun: new Date(1_000_000).toISOString(), history: [] }
  };

  assert.equal(recoverStaleAutomationRuns(state, 1_000_000 + MAX_AUTOMATION_RUNTIME_MS - 1), false);
  assert.equal(state.current.status, 'RUNNING');
  assert.equal(state.current.history.length, 0);
});

test('marks overdue runs failed and preserves a recovery entry in history', () => {
  const previousRun = { date: '20/11/2026, 11:32:31', status: 'FAILED', duration: '96.8s' };
  const state = {
    stale: {
      status: 'RUNNING',
      lastRun: new Date(1_000_000).toISOString(),
      logs: 'Verificando dependencias e iniciando ejecución...',
      history: [previousRun],
      runId: 'old-run'
    }
  };
  const now = 1_000_000 + MAX_AUTOMATION_RUNTIME_MS;

  assert.equal(recoverStaleAutomationRuns(state, now), true);
  assert.equal(state.stale.status, 'FAILED');
  assert.equal(state.stale.duration, 'Interrumpida');
  assert.equal(state.stale.history.length, 2);
  assert.equal(state.stale.history[0].status, 'FAILED');
  assert.equal(state.stale.history[0].duration, 'Interrumpida');
  assert.equal(state.stale.history[1], previousRun);
  assert.equal(state.stale.runId, undefined);
  assert.match(state.stale.logs, /más de 6 horas/);
  assert.equal(recoverStaleAutomationRuns(state, now), false);
});

test('recovers RUNNING entries with an invalid start time without changing other statuses', () => {
  const state = {
    invalid: { status: 'RUNNING', lastRun: 'invalid-date', history: [] },
    passed: { status: 'PASS', lastRun: null, history: [] }
  };

  assert.equal(recoverStaleAutomationRuns(state, 1_000_000), true);
  assert.equal(state.invalid.status, 'FAILED');
  assert.equal(state.passed.status, 'PASS');
});
