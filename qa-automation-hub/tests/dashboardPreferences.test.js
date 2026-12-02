const test = require('node:test');
const assert = require('node:assert/strict');
const { HOME_DASHBOARD_CARD_IDS, normalizeDashboardPreferences } = require('../dashboardPreferences');

test('normalizes card order and appends cards added by newer versions', () => {
  const result = normalizeDashboardPreferences({
    visibleCardIds: ['plans', 'plans', 'automation'],
    cardOrder: ['plans']
  });

  assert.deepEqual(result.visibleCardIds, ['plans', 'automation']);
  assert.deepEqual(result.cardOrder, ['plans', ...HOME_DASHBOARD_CARD_IDS.filter(id => id !== 'plans')]);
});

test('rejects empty selections and unknown card identifiers', () => {
  assert.equal(normalizeDashboardPreferences({ visibleCardIds: [], cardOrder: [] }), null);
  assert.equal(normalizeDashboardPreferences({
    visibleCardIds: ['unknown'],
    cardOrder: ['automation']
  }), null);
});
