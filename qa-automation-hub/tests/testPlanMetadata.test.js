const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeOptionalHttpUrl,
  normalizeTestPlanReferenceLinks,
  parseTestPlanAttachment
} = require('../testPlanMetadata');

test('normalizes HTTP links and rejects unsafe protocols or embedded credentials', () => {
  assert.equal(normalizeOptionalHttpUrl(' https://jira.example/browse/QAS-42 ', 'PBI'), 'https://jira.example/browse/QAS-42');
  assert.equal(normalizeOptionalHttpUrl('', 'PBI'), '');
  assert.throws(() => normalizeOptionalHttpUrl('javascript:alert(1)', 'PBI'), /HTTP o HTTPS/);
  assert.throws(() => normalizeOptionalHttpUrl('https://user:pass@example.com', 'PBI'), /credenciales/);
});

test('normalizes documentation links and rejects incomplete entries', () => {
  assert.deepEqual(normalizeTestPlanReferenceLinks([
    { label: 'Especificación', url: 'https://docs.example/spec' },
    { label: '', url: '' }
  ]), [{ label: 'Especificación', url: 'https://docs.example/spec' }]);
  assert.throws(
    () => normalizeTestPlanReferenceLinks([{ label: 'Especificación', url: '' }]),
    /Completa el título y la URL/
  );
  assert.throws(() => normalizeTestPlanReferenceLinks([null]), /no es válido/);
  assert.throws(
    () => normalizeTestPlanReferenceLinks(Array.from({ length: 31 }, (_, index) => ({
      label: `Enlace ${index}`,
      url: `https://docs.example/${index}`
    }))),
    /No se permiten más de 30/
  );
});

test('validates attachment formats and returns a safe file name and binary content', () => {
  const attachment = parseTestPlanAttachment({
    name: '..\\private\\requirements.pdf',
    contentBase64: Buffer.from('Contenido de prueba').toString('base64')
  });

  assert.equal(attachment.name, 'requirements.pdf');
  assert.equal(attachment.contentType, 'application/pdf');
  assert.equal(attachment.buffer.toString(), 'Contenido de prueba');
  assert.throws(
    () => parseTestPlanAttachment({ name: 'script.html', contentBase64: 'PHNjcmlwdD4=' }),
    /Formato no permitido/
  );
  assert.throws(() => parseTestPlanAttachment(null), /nombre del archivo/);
  const oversizedContent = Buffer.alloc(10 * 1024 * 1024 + 1).toString('base64');
  assert.throws(
    () => parseTestPlanAttachment({ name: 'large.pdf', contentBase64: oversizedContent }),
    error => error.statusCode === 413
  );
});
