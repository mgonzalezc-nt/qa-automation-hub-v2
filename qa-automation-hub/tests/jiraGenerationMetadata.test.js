const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildQasGenerationJql,
  buildQasRelatedIssuesJql
} = require('../jiraExplorerBackend');

test('builds a QAS filter for a component and epic', () => {
  assert.equal(
    buildQasGenerationJql({ componentId: '10001', epicKey: 'qas-42' }),
    'project = QAS AND component = 10001 AND parent = QAS-42 ORDER BY updated DESC'
  );
});

test('rejects invalid Jira filter identifiers', () => {
  assert.throws(
    () => buildQasGenerationJql({ componentId: '10001 OR project = QAT', epicKey: 'QAS-42' }),
    /componente de QAS válido/
  );
  assert.throws(
    () => buildQasGenerationJql({ componentId: '10001', epicKey: 'QAS-42 OR project=QAT' }),
    /épica de QAS válida/
  );
});

test('builds a fixed-project query for issues related to the selected QAS', () => {
  assert.equal(
    buildQasRelatedIssuesJql('qas-42'),
    'project = QAS AND (parent = QAS-42 OR issue in linkedIssues("QAS-42")) ORDER BY updated DESC'
  );
  assert.throws(
    () => buildQasRelatedIssuesJql('QAS-42 OR project = QAT'),
    /solicitud QAS válida/
  );
});
