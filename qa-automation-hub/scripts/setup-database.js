const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
require('@next/env').loadEnvConfig(process.cwd());
const { APP_ROOT, getPool } = require('../database');
const { hashPassword, normalizeEmail, validatePassword } = require('../auth');
let pool;

// Lee un documento JSON heredado o devuelve el valor inicial indicado.
async function readLegacyDocument(fileName, fallback) {
  const filePath = path.join(APP_ROOT, 'data', fileName);
  if (!fs.existsSync(filePath)) return fallback;
  return JSON.parse(await fs.promises.readFile(filePath, 'utf8'));
}

// Prepara el esquema, importa documentos y crea el administrador inicial si hace falta.
async function main() {
  pool = getPool();
  const schema = await fs.promises.readFile(path.join(APP_ROOT, 'db', 'schema.sql'), 'utf8');
  await pool.query(schema);

  const documents = [
    ['automation_state', 'state.json', {}],
    ['test_plans', 'test_plans.json', { plans: [] }],
    ['learning_examples', 'ollama_learning.json', { examples: [] }]
  ];

  for (const [key, fileName, fallback] of documents) {
    const payload = await readLegacyDocument(fileName, fallback);
    await pool.query(
      `INSERT INTO app_documents (document_key, payload)
       VALUES ($1, $2::jsonb)
       ON CONFLICT (document_key) DO NOTHING`,
      [key, JSON.stringify(payload)]
    );
    const result = await pool.query('SELECT updated_at FROM app_documents WHERE document_key = $1', [key]);
    console.log(`Documento ${key}: disponible en PostgreSQL (${result.rows[0].updated_at.toISOString()}).`);
  }

  const existingAdmins = await pool.query(
    `SELECT id FROM app_users WHERE role = 'admin' AND is_active = true LIMIT 1`
  );
  if (!existingAdmins.rowCount) {
    const email = normalizeEmail(process.env.INITIAL_ADMIN_EMAIL);
    const password = process.env.INITIAL_ADMIN_PASSWORD;
    const displayName = String(process.env.INITIAL_ADMIN_NAME || 'Administrador').trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new Error('Define INITIAL_ADMIN_EMAIL con un email válido para crear el primer administrador.');
    }
    validatePassword(password);
    const passwordHash = await hashPassword(password);
    await pool.query(
      `INSERT INTO app_users (id, email, display_name, password_hash, role)
       VALUES ($1, $2, $3, $4, 'admin')
       ON CONFLICT DO NOTHING`,
      [randomUUID(), email, displayName, passwordHash]
    );
    const createdAdmin = await pool.query(
      `SELECT id FROM app_users WHERE lower(email) = $1 AND role = 'admin' AND is_active = true`,
      [email]
    );
    if (!createdAdmin.rowCount) {
      throw new Error('No se pudo crear el administrador inicial. Comprueba si el email ya existe con otro rol.');
    }
    console.log(`Administrador inicial creado: ${email}`);
  } else {
    console.log('Ya existe un administrador activo; se conserva sin cambios.');
  }

  console.log('PostgreSQL está preparado. Los JSON originales se conservan como copia de seguridad.');
  await pool.end();
}

main().catch(error => {
  console.error('Error preparando PostgreSQL:', error.message);
  process.exitCode = 1;
  if (pool) {
    pool.end().catch(closeError => {
      console.error('Error cerrando la conexión PostgreSQL:', closeError.message);
    });
  }
});
