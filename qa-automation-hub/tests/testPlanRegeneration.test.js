const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const officeParser = require('officeparser');
const {
  buildPlanRegenerationContext,
  readTestPlanAttachmentContent,
  applyRegeneratedTestPlan,
  undoTestPlanRegeneration
} = require('../testPlanHubBackend');

test('regeneration context includes the previous plan, linked references, QAS, and document text', () => {
  const context = buildPlanRegenerationContext({
    currentContent: {
      testPlanTitle: 'Plan anterior',
      description: 'Descripción previa',
      testCases: [{
        tcName: 'Caso anterior',
        description: 'Cobertura anterior',
        steps: [{ action: 'Acceder al módulo', data: '-', expectedResult: 'Se muestra el módulo' }]
      }]
    },
    qasGeneration: {
      issue: { key: 'QAS-12', summary: 'Solicitud QA' },
      product: { name: 'Producto' },
      scope: { name: 'Épica' }
    },
    referenceLinks: [{ label: 'Requisitos', url: 'https://example.test/requirements' }],
    attachmentContexts: [{ name: 'detalle.txt', text: 'Regla funcional adicional.' }]
  });

  assert.match(context, /Plan anterior/);
  assert.match(context, /Caso anterior/);
  assert.match(context, /Acceder al módulo/);
  assert.match(context, /QAS-12/);
  assert.match(context, /https:\/\/example\.test\/requirements/);
  assert.match(context, /Regla funcional adicional/);
});

test('regeneration can be undone without reverting references or attachments', () => {
  const originalCases = [{
    tcKey: 'QAL-TC-01',
    tcName: 'Caso original',
    description: 'Cobertura original',
    steps: [{ stepNumber: 1, action: 'Paso original', data: '-', expectedResult: 'Resultado original' }]
  }, {
    tcKey: 'QAL-TC-02',
    tcName: 'Caso sin pasos',
    description: 'Cobertura adicional',
    steps: []
  }];
  const plan = {
    id: 'tp-1',
    status: 'Borrador',
    testPlanTitle: 'Plan original',
    description: 'Descripción original',
    testCases: originalCases,
    ollamaInitialSnapshot: {
      testPlanTitle: 'Plan original',
      description: 'Descripción original',
      testCases: originalCases
    },
    attachments: [{ id: 'file-1', name: 'contexto.txt' }],
    referenceLinks: []
  };
  const regenerated = applyRegeneratedTestPlan(
    plan,
    {
      testPlanTitle: 'Plan actualizado',
      description: 'Descripción actualizada',
      testCases: [{ tcKey: 'QAL-TC-01', tcName: 'Caso actualizado', steps: [] }],
      modelUsed: 'test-model'
    },
    {
      testPlanTitle: 'Plan original editado',
      description: 'Descripción original editada',
      testCases: originalCases
    },
    [{ label: 'Requisitos', url: 'https://example.test/requirements' }],
    'https://jira.example.test/browse/QAS-1',
    'https://jira.example.test/browse/QAS-2'
  );

  assert.equal(regenerated.testPlanTitle, 'Plan actualizado');
  assert.equal(regenerated.regenerationUndo.testPlanTitle, 'Plan original editado');
  assert.equal(regenerated.modelUsed, 'test-model');

  const restored = undoTestPlanRegeneration(regenerated);
  assert.equal(restored.testPlanTitle, 'Plan original editado');
  assert.equal(restored.description, 'Descripción original editada');
  assert.deepEqual(restored.testCases, originalCases);
  assert.deepEqual(restored.referenceLinks, [{ label: 'Requisitos', url: 'https://example.test/requirements' }]);
  assert.deepEqual(restored.attachments, [{ id: 'file-1', name: 'contexto.txt' }]);
  assert.equal(restored.regenerationUndo, null);
});

test('regeneration context is bounded when source documents are large', () => {
  const context = buildPlanRegenerationContext({
    currentContent: {
      testPlanTitle: 'Plan anterior',
      description: 'x'.repeat(12000),
      testCases: []
    },
    referenceLinks: [{ label: 'Documento', url: 'https://example.test/document' }],
    attachmentContexts: [{ name: 'grande.txt', text: 'y'.repeat(20000) }]
  });

  assert.ok(context.length <= 30000);
  assert.match(context, /Contenido truncado por límite/);
});

test('reads text attachments and explains unsupported legacy Office formats', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-forge-regeneration-'));
  const filePath = path.join(directory, 'contexto.txt');
  try {
    fs.writeFileSync(filePath, 'Requisito de prueba');
    assert.equal(await readTestPlanAttachmentContent(filePath, 'contexto.txt'), 'Requisito de prueba');
    await assert.rejects(
      readTestPlanAttachmentContent(path.join(directory, 'legacy.doc'), 'legacy.doc'),
      /convierte el archivo al formato DOCX, XLSX, PPTX o PDF/
    );
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('parses stored Office attachments using their original extension and cleans up the temporary copy', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-forge-office-'));
  const filePath = path.join(directory, 'attachment.bin');
  const originalParser = officeParser.parseOfficeAsync;
  fs.writeFileSync(filePath, 'office content');

  try {
    officeParser.parseOfficeAsync = async parserFilePath => {
      assert.equal(path.extname(parserFilePath), '.docx');
      assert.equal(fs.readFileSync(parserFilePath, 'utf8'), 'office content');
      return 'Texto extraído';
    };

    assert.equal(await readTestPlanAttachmentContent(filePath, 'requirements.docx'), 'Texto extraído');
    assert.deepEqual(fs.readdirSync(directory), ['attachment.bin']);
  } finally {
    officeParser.parseOfficeAsync = originalParser;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
