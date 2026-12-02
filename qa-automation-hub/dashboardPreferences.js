const HOME_DASHBOARD_CARD_IDS = [
  'automation',
  'passRate',
  'plans',
  'cases',
  'evidence',
  'learning',
  'activity',
  'running',
  'failed',
  'idle',
  'drafts',
  'groups'
];

const homeDashboardCardIdSet = new Set(HOME_DASHBOARD_CARD_IDS);

function normalizeCardIds(value) {
  if (!Array.isArray(value) || value.some(id => typeof id !== 'string' || !homeDashboardCardIdSet.has(id))) {
    return null;
  }
  return [...new Set(value)];
}

function normalizeDashboardPreferences(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;

  const visibleCardIds = normalizeCardIds(value.visibleCardIds);
  const requestedOrder = normalizeCardIds(value.cardOrder);
  if (!visibleCardIds?.length || !requestedOrder) return null;

  return {
    visibleCardIds,
    cardOrder: [
      ...requestedOrder,
      ...HOME_DASHBOARD_CARD_IDS.filter(id => !requestedOrder.includes(id))
    ]
  };
}

module.exports = {
  HOME_DASHBOARD_CARD_IDS,
  normalizeDashboardPreferences
};
