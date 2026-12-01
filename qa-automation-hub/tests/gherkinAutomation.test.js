const test = require('node:test');
const assert = require('node:assert/strict');
const { createGherkinDraft, parseApprovedGherkin } = require('../gherkinAutomation');
const { generateSignoAutomationsFromGherkin } = require('../signoGenerator');

test('creates a Spanish Gherkin draft from Jira actions, test data and expected results', () => {
  const draft = createGherkinDraft({
    issueKey: 'QAL-42',
    summary: 'Alta de usuario',
    steps: [
      { action: 'Abrir el formulario', data: 'Usuario "QA"', expected: 'Se muestra el formulario' },
      { action: 'Cuando se guarda', data: '', expected: 'El usuario queda creado' }
    ]
  });

  assert.match(draft, /^# language: es/m);
  assert.match(draft, /Característica: Alta de usuario/);
  assert.match(draft, /Cuando Abrir el formulario con los datos "Usuario \\"QA\\""/);
  assert.match(draft, /Entonces Se muestra el formulario/);
  assert.match(draft, /Cuando se guarda/);
});

test('parses approved steps and retains test data for the step generator', () => {
  const parsed = parseApprovedGherkin([
    '# language: es',
    'Característica: Validación',
    '  Escenario: Guardar',
    '    Cuando se informa el campo con los datos "QAL-42"',
    '    Entonces aparece la confirmación'
  ].join('\n'));

  assert.equal(parsed.steps.length, 2);
  assert.equal(parsed.steps[0].keyword, 'Cuando');
  assert.equal(parsed.steps[0].data, 'QAL-42');
  assert.equal(parsed.steps[1].keyword, 'Entonces');
});

test('generates step definitions matching the approved Gherkin without rewriting it', () => {
  const gherkinContent = [
    '# language: es',
    'Característica: Validación',
    '  Escenario: Confirmación',
    '    Entonces La página contiene: "OK."'
  ].join('\n');

  const generated = generateSignoAutomationsFromGherkin({
    gherkinContent,
    moduleName: 'validacion'
  });

  assert.equal(generated.featureContent, `${gherkinContent}\n`);
  assert.ok(generated.stepContent.includes(`Then(${JSON.stringify('La página contiene: "OK."')}`));
  assert.doesNotThrow(() => new Function(generated.stepContent));
});

test('rejects Gherkin without a scenario or executable steps', () => {
  assert.throws(
    () => parseApprovedGherkin('# language: es\nCaracterística: Vacía'),
    /Escenario/
  );
  assert.throws(
    () => parseApprovedGherkin('# language: es\nCaracterística: Vacía\nEscenario: Sin pasos'),
    /Añade al menos un paso/
  );
});
