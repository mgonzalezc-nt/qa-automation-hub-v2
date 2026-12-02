const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeGenerationAdditionalContext } = require('../testPlanHubBackend');

test('normalizes optional additional generation context', () => {
  assert.equal(normalizeGenerationAdditionalContext('  contexto funcional  '), 'contexto funcional');
  assert.equal(normalizeGenerationAdditionalContext(''), '');
  assert.equal(normalizeGenerationAdditionalContext(null), '');
});

test('rejects invalid or oversized additional generation context', () => {
  assert.throws(() => normalizeGenerationAdditionalContext({ text: 'contexto' }), /debe ser texto/);
  assert.throws(() => normalizeGenerationAdditionalContext('x'.repeat(5001)), /5000 caracteres/);
  assert.equal(normalizeGenerationAdditionalContext('x'.repeat(5000)).length, 5000);
});
