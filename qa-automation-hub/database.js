const fs = require('node:fs');
const path = require('node:path');
const { Pool } = require('pg');
const { APP_ROOT } = require('./appPaths');
const poolKey = Symbol.for('qa-forge.postgres.pool');

// Crea o devuelve el pool PostgreSQL compartido por la aplicación.
function getPool() {
  if (!process.env.DATABASE_URL) {
    throw new Error('Falta DATABASE_URL. Configura la conexión PostgreSQL local en .env.local.');
  }

  if (!globalThis[poolKey]) {
    globalThis[poolKey] = new Pool({
      connectionString: process.env.DATABASE_URL,
      max: 10,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 5000,
      application_name: 'qa-forge'
    });
  }

  return globalThis[poolKey];
}

// Ejecuta una consulta usando el pool común.
function query(text, values) {
  return getPool().query(text, values);
}

// Lee un JSON heredado o devuelve una copia del valor alternativo.
function readLegacyJson(filePath, fallback) {
  if (!filePath || !fs.existsSync(filePath)) return structuredClone(fallback);

  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (error) {
    throw new Error(`No se pudo importar el archivo JSON ${filePath}: ${error.message}`);
  }
}

// Obtiene un documento JSONB e importa el archivo antiguo si aún no existe.
async function getDocument(key, fallback, legacyFileName) {
  const result = await query('SELECT payload FROM app_documents WHERE document_key = $1', [key]);
  if (result.rowCount) return result.rows[0].payload;

  const legacyPath = legacyFileName ? path.join(APP_ROOT, 'data', legacyFileName) : null;
  const legacyPayload = readLegacyJson(legacyPath, fallback);
  await query(
    `INSERT INTO app_documents (document_key, payload)
     VALUES ($1, $2::jsonb)
     ON CONFLICT (document_key) DO NOTHING`,
    [key, JSON.stringify(legacyPayload)]
  );

  const persisted = await query('SELECT payload FROM app_documents WHERE document_key = $1', [key]);
  if (!persisted.rowCount) throw new Error(`No se pudo inicializar el documento ${key} en PostgreSQL.`);
  return persisted.rows[0].payload;
}

// Inserta o reemplaza el contenido JSONB de un documento.
async function setDocument(key, payload) {
  await query(
    `INSERT INTO app_documents (document_key, payload, updated_at)
     VALUES ($1, $2::jsonb, now())
     ON CONFLICT (document_key)
     DO UPDATE SET payload = EXCLUDED.payload, updated_at = now()`,
    [key, JSON.stringify(payload)]
  );
}

module.exports = { APP_ROOT, getPool, query, getDocument, setDocument };
