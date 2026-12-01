const test = require('node:test');
const assert = require('node:assert/strict');
const { buildQasGenerationJql } = require('../jiraExplorerBackend');

test('builds a QAS filter for a component and Jira version', () => {
  assert.equal(
    buildQasGenerationJql({ componentId: '10001', scopeType: 'version', scopeId: '20002' }),
    'project = QAS AND component = 10001 AND fixVersion = 20002 ORDER BY updated DESC'
  );
});

test('builds a QAS filter for a component and epic', () => {
  assert.equal(
    buildQasGenerationJql({ componentId: '10001', scopeType: 'epic', scopeId: 'qas-42' }),
    'project = QAS AND component = 10001 AND parent = QAS-42 ORDER BY updated DESC'
  );
});

test('rejects invalid Jira filter identifiers', () => {
  assert.throws(
    () => buildQasGenerationJql({ componentId: '10001 OR project = QAT', scopeType: 'version', scopeId: '20002' }),
    /componente de QAS válido/
  );
  assert.throws(
    () => buildQasGenerationJql({ componentId: '10001', scopeType: 'epic', scopeId: 'QAS-42 OR project=QAT' }),
    /versión o épica de QAS válida/
  );
});
