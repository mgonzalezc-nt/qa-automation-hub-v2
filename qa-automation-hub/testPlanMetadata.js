const MAX_TEST_PLAN_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const MAX_TEST_PLAN_REFERENCE_LINKS = 30;

const ATTACHMENT_TYPES = {
  '.csv': 'text/csv',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.md': 'text/markdown',
  '.odp': 'application/vnd.oasis.opendocument.presentation',
  '.ods': 'application/vnd.oasis.opendocument.spreadsheet',
  '.odt': 'application/vnd.oasis.opendocument.text',
  '.pdf': 'application/pdf',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.txt': 'text/plain',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
};

// Añade un código HTTP a los errores de validación devueltos por las rutas.
function createValidationError(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

// Valida enlaces externos y permite únicamente destinos HTTP o HTTPS.
function normalizeOptionalHttpUrl(value, label) {
  const input = String(value || '').trim();
  if (!input) return '';

  let url;
  try {
    url = new URL(input);
  } catch {
    throw createValidationError(`${label} debe ser una URL válida.`);
  }

  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw createValidationError(`${label} debe usar HTTP o HTTPS y no incluir credenciales.`);
  }

  return url.href;
}

// Limpia y valida la lista de enlaces de documentación del Test Plan.
function normalizeTestPlanReferenceLinks(links) {
  if (links === undefined || links === null) return [];
  if (!Array.isArray(links)) {
    throw createValidationError('Los enlaces de documentación deben enviarse como una lista.');
  }
  if (links.length > MAX_TEST_PLAN_REFERENCE_LINKS) {
    throw createValidationError(`No se permiten más de ${MAX_TEST_PLAN_REFERENCE_LINKS} enlaces.`);
  }

  return links.flatMap((link, index) => {
    if (!link || typeof link !== 'object' || Array.isArray(link)) {
      throw createValidationError(`El enlace ${index + 1} no es válido.`);
    }
    const label = String(link?.label || '').trim().slice(0, 120);
    const rawUrl = String(link?.url || '').trim();
    if (!label && !rawUrl) return [];
    if (!label || !rawUrl) {
      throw createValidationError(`Completa el título y la URL del enlace ${index + 1}.`);
    }

    return [{
      label,
      url: normalizeOptionalHttpUrl(rawUrl, `El enlace ${index + 1}`)
    }];
  });
}

// Valida el nombre, formato y tamaño de un archivo antes de almacenarlo.
function parseTestPlanAttachment(input = {}) {
  const name = input?.name;
  const contentBase64 = input?.contentBase64;
  const suppliedName = String(name || '').trim();
  const baseName = suppliedName.split(/[\\/]/).pop() || '';
  if (!baseName || baseName.length > 180) {
    throw createValidationError('El nombre del archivo no es válido.');
  }

  const extension = baseName.slice(baseName.lastIndexOf('.')).toLowerCase();
  const contentType = ATTACHMENT_TYPES[extension];
  if (!contentType) {
    throw createValidationError('Formato no permitido. Usa PDF, Office, ODT, CSV, TXT o Markdown.', 415);
  }

  const encoded = String(contentBase64 || '');
  if (!encoded || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) {
    throw createValidationError('El contenido del archivo no es válido.');
  }

  const buffer = Buffer.from(encoded, 'base64');
  if (!buffer.length || buffer.length > MAX_TEST_PLAN_ATTACHMENT_BYTES) {
    throw createValidationError('Cada archivo debe ocupar entre 1 byte y 10 MB.', 413);
  }
  if (buffer.toString('base64').replace(/=+$/, '') !== encoded.replace(/=+$/, '')) {
    throw createValidationError('El contenido del archivo no está codificado correctamente.');
  }

  const safeName = baseName.replace(/[<>:"/\\|?*\x00-\x1F]/g, '_');
  return { name: safeName, contentType, size: buffer.length, buffer };
}

module.exports = {
  MAX_TEST_PLAN_ATTACHMENT_BYTES,
  normalizeOptionalHttpUrl,
  normalizeTestPlanReferenceLinks,
  parseTestPlanAttachment
};
