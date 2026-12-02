const {
  createHash,
  randomBytes,
  randomUUID,
  scrypt,
  timingSafeEqual
} = require('node:crypto');
const { promisify } = require('node:util');
const { query, getPool } = require('./database');

const scryptAsync = promisify(scrypt);
const SESSION_COOKIE = 'qa_forge_session';
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const REMEMBERED_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const VALID_ROLES = new Set(['admin', 'operator', 'viewer']);

function getSessionTtlMs(rememberMe) {
  return rememberMe === true ? REMEMBERED_SESSION_TTL_MS : SESSION_TTL_MS;
}

// Expone los datos de usuario permitidos, excluyendo credenciales internas.
function publicUser(user) {
  return {
    id: user.id,
    email: user.email,
    displayName: user.display_name,
    role: user.role,
    isActive: user.is_active
  };
}

// Normaliza el email para validación, almacenamiento y búsquedas coherentes.
function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

// Comprueba los requisitos mínimos de seguridad de una contraseña.
function validatePassword(password) {
  if (typeof password !== 'string' || password.length < 12 || password.length > 200) {
    throw new Error('La contraseña debe tener entre 12 y 200 caracteres.');
  }
}

// Genera un hash seguro de contraseña con salt individual.
async function hashPassword(password) {
  validatePassword(password);
  const salt = randomBytes(16).toString('hex');
  const derived = await scryptAsync(password, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return `scrypt$${salt}$${Buffer.from(derived).toString('hex')}`;
}

// Compara una contraseña con el hash guardado sin exponerlo.
async function verifyPassword(password, storedHash) {
  const [algorithm, salt, expectedHex] = String(storedHash || '').split('$');
  if (algorithm !== 'scrypt' || !salt || !/^[a-f0-9]{128}$/i.test(expectedHex || '')) return false;
  const derived = Buffer.from(await scryptAsync(password, salt, 64, {
    N: 16384,
    r: 8,
    p: 1,
    maxmem: 64 * 1024 * 1024
  }));
  const expected = Buffer.from(expectedHex, 'hex');
  return derived.length === expected.length && timingSafeEqual(derived, expected);
}

// Calcula el hash del token de sesión para persistirlo de forma segura.
function hashSessionToken(token) {
  return createHash('sha256').update(token).digest('hex');
}

// Extrae el token de sesión de la cookie de autenticación.
function getSessionToken(request) {
  const cookieHeader = request.headers.get('cookie') || '';
  const pair = cookieHeader.split(';').map(value => value.trim()).find(value => value.startsWith(`${SESSION_COOKIE}=`));
  if (!pair) return '';
  return decodeURIComponent(pair.slice(SESSION_COOKIE.length + 1));
}

// Construye la cookie de sesión con sus opciones de seguridad.
function sessionCookie(value, maxAge) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  return `${SESSION_COOKIE}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

// Busca un usuario activo asociado al token de sesión recibido.
async function getUserForSessionToken(token) {
  if (!token || token.length > 128) return null;
  const result = await query(
    `SELECT u.id, u.email, u.display_name, u.role, u.is_active
     FROM app_sessions s
     JOIN app_users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > now() AND u.is_active = true`,
    [hashSessionToken(token)]
  );
  return result.rowCount ? publicUser(result.rows[0]) : null;
}

// Obtiene el usuario autenticado a partir de la petición HTTP.
async function getRequestUser(request) {
  return getUserForSessionToken(getSessionToken(request));
}

// Construye una respuesta JSON con cabeceras y estado HTTP.
function jsonResponse(payload, status = 200, headers = {}) {
  return Response.json(payload, { status, headers });
}

// Lee y valida el cuerpo JSON de una petición de autenticación.
async function parseRequestBody(request) {
  let body;
  try {
    body = await request.json();
  } catch {
    const error = new Error('El cuerpo de la petición debe ser JSON válido.');
    error.statusCode = 400;
    throw error;
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    const error = new Error('El cuerpo de la petición debe ser un objeto JSON.');
    error.statusCode = 400;
    throw error;
  }
  return body;
}

// Valida las credenciales e inicia una sesión de usuario.
async function login(request) {
  const body = await parseRequestBody(request);
  const email = normalizeEmail(body.email);
  const password = typeof body.password === 'string' ? body.password : '';
  const sessionTtlMs = getSessionTtlMs(body.rememberMe);

  if (!email || !password) return jsonResponse({ ok: false, error: 'Introduce email y contraseña.' }, 400);
  const result = await query(
    `SELECT id, email, display_name, password_hash, role, is_active
     FROM app_users WHERE lower(email) = $1`,
    [email]
  );
  const user = result.rows[0];
  if (!user || !user.is_active || !(await verifyPassword(password, user.password_hash))) {
    return jsonResponse({ ok: false, error: 'Email o contraseña incorrectos.' }, 401);
  }

  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + sessionTtlMs);
  await query(
    'INSERT INTO app_sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)',
    [hashSessionToken(token), user.id, expiresAt]
  );
  return jsonResponse(
    { ok: true, user: publicUser(user) },
    200,
    { 'Set-Cookie': sessionCookie(token, sessionTtlMs / 1000) }
  );
}

// Invalida la sesión actual y elimina su cookie del navegador.
async function logout(request) {
  const token = getSessionToken(request);
  if (token) await query('DELETE FROM app_sessions WHERE token_hash = $1', [hashSessionToken(token)]);
  return jsonResponse(
    { ok: true },
    200,
    { 'Set-Cookie': sessionCookie('', 0) }
  );
}

// Verifica que la petición pertenezca a un administrador activo.
async function requireAdmin(request) {
  const user = await getRequestUser(request);
  if (!user) return { response: jsonResponse({ ok: false, error: 'Inicia sesión para continuar.' }, 401) };
  if (user.role !== 'admin') return { response: jsonResponse({ ok: false, error: 'Se requiere el rol de administrador.' }, 403) };
  return { user };
}

// Devuelve la lista de usuarios a una sesión administradora.
async function listUsers(request) {
  const access = await requireAdmin(request);
  if (access.response) return access.response;
  const users = await query(
    `SELECT id, email, display_name, role, is_active, created_at
     FROM app_users ORDER BY lower(display_name), lower(email)`
  );
  return jsonResponse({ ok: true, users: users.rows.map(publicUser) });
}

// Valida e inserta una cuenta nueva con su contraseña cifrada.
async function createUser(request) {
  const access = await requireAdmin(request);
  if (access.response) return access.response;
  const body = await parseRequestBody(request);
  const email = normalizeEmail(body.email);
  const displayName = String(body.displayName || '').trim();
  const role = String(body.role || '');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return jsonResponse({ ok: false, error: 'Introduce un email válido.' }, 400);
  }
  if (!displayName || displayName.length > 120) {
    return jsonResponse({ ok: false, error: 'El nombre debe tener entre 1 y 120 caracteres.' }, 400);
  }
  if (!VALID_ROLES.has(role)) return jsonResponse({ ok: false, error: 'El rol seleccionado no es válido.' }, 400);
  if (typeof body.password !== 'string' || body.password.length < 12 || body.password.length > 200) {
    return jsonResponse({ ok: false, error: 'La contraseña debe tener entre 12 y 200 caracteres.' }, 400);
  }

  const passwordHash = await hashPassword(body.password);
  let result;
  try {
    result = await query(
      `INSERT INTO app_users (id, email, display_name, password_hash, role)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, email, display_name, role, is_active, created_at`,
      [randomUUID(), email, displayName, passwordHash, role]
    );
  } catch (error) {
    if (error.code === '23505') {
      return jsonResponse({ ok: false, error: 'Ya existe una cuenta con ese email.' }, 409);
    }
    throw error;
  }
  return jsonResponse({ ok: true, user: publicUser(result.rows[0]) }, 201);
}

// Actualiza los datos, permisos, estado o contraseña de un usuario.
async function updateUser(request, userId) {
  const access = await requireAdmin(request);
  if (access.response) return access.response;
  const body = await parseRequestBody(request);
  const role = body.role === undefined ? undefined : String(body.role);
  const active = body.isActive;
  const displayName = body.displayName === undefined ? undefined : String(body.displayName).trim();
  if (role !== undefined && !VALID_ROLES.has(role)) {
    return jsonResponse({ ok: false, error: 'El rol seleccionado no es válido.' }, 400);
  }
  if (active !== undefined && typeof active !== 'boolean') {
    return jsonResponse({ ok: false, error: 'El estado activo debe ser verdadero o falso.' }, 400);
  }
  if (displayName !== undefined && (!displayName || displayName.length > 120)) {
    return jsonResponse({ ok: false, error: 'El nombre debe tener entre 1 y 120 caracteres.' }, 400);
  }
  if (body.password !== undefined &&
      (typeof body.password !== 'string' || body.password.length < 12 || body.password.length > 200)) {
    return jsonResponse({ ok: false, error: 'La contraseña debe tener entre 12 y 200 caracteres.' }, 400);
  }
  if (active === false && userId === access.user.id) {
    return jsonResponse({ ok: false, error: 'No puedes desactivar tu propia cuenta.' }, 400);
  }

  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1::bigint)', [74190822]);
    const targetResult = await client.query(
      'SELECT id, role, is_active FROM app_users WHERE id = $1 FOR UPDATE',
      [userId]
    );
    if (!targetResult.rowCount) {
      await client.query('ROLLBACK');
      return jsonResponse({ ok: false, error: 'Usuario no encontrado.' }, 404);
    }

    const target = targetResult.rows[0];
    const becomesAdmin = (role ?? target.role) === 'admin' && (active ?? target.is_active);
    if (target.role === 'admin' && target.is_active && !becomesAdmin) {
      const count = await client.query(
        `SELECT count(*)::int AS total FROM app_users
         WHERE role = 'admin' AND is_active = true AND id <> $1`,
        [userId]
      );
      if (count.rows[0].total === 0) {
        await client.query('ROLLBACK');
        return jsonResponse({ ok: false, error: 'Debe quedar al menos un administrador activo.' }, 409);
      }
    }

    const values = [userId];
    const setClauses = ['updated_at = now()'];
    if (role !== undefined) {
      values.push(role);
      setClauses.push(`role = $${values.length}`);
    }
    if (active !== undefined) {
      values.push(active);
      setClauses.push(`is_active = $${values.length}`);
    }
    if (displayName !== undefined) {
      values.push(displayName);
      setClauses.push(`display_name = $${values.length}`);
    }
    if (body.password !== undefined) {
      const passwordHash = await hashPassword(body.password);
      values.push(passwordHash);
      setClauses.push(`password_hash = $${values.length}`);
      await client.query('DELETE FROM app_sessions WHERE user_id = $1', [userId]);
    } else if (active === false) {
      await client.query('DELETE FROM app_sessions WHERE user_id = $1', [userId]);
    }

    const updated = await client.query(
      `UPDATE app_users SET ${setClauses.join(', ')}
       WHERE id = $1
       RETURNING id, email, display_name, role, is_active, created_at`,
      values
    );
    await client.query('COMMIT');
    return jsonResponse({ ok: true, user: publicUser(updated.rows[0]) });
  } catch (error) {
    await client.query('ROLLBACK');
    if (error.code === '23505') {
      return jsonResponse({ ok: false, error: 'Ya existe una cuenta con ese email.' }, 409);
    }
    throw error;
  } finally {
    client.release();
  }
}

// Despacha las rutas de login, logout y administración de usuarios.
async function handleAuthRequest(request) {
  const url = new URL(request.url);
  const pathname = url.pathname;
  const method = request.method.toUpperCase();
  if (pathname === '/api/auth/login' && method === 'POST') return login(request);
  if (pathname === '/api/auth/logout' && method === 'POST') return logout(request);
  if (pathname === '/api/auth/session' && method === 'GET') {
    const user = await getRequestUser(request);
    return jsonResponse({ ok: true, authenticated: Boolean(user), user });
  }
  if (pathname === '/api/users' && method === 'GET') return listUsers(request);
  if (pathname === '/api/users' && method === 'POST') return createUser(request);
  const userMatch = pathname.match(/^\/api\/users\/([^/]+)$/);
  if (userMatch && method === 'PATCH') return updateUser(request, decodeURIComponent(userMatch[1]));
  return jsonResponse({ ok: false, error: 'Ruta de autenticación no encontrada.' }, 404);
}

// Autoriza el acceso API según la sesión y el rol del usuario.
async function authorizeApiRequest(request) {
  const user = await getRequestUser(request);
  if (!user) return { user: null, response: jsonResponse({ ok: false, error: 'Inicia sesión para continuar.' }, 401) };
  if (user.role === 'viewer' && !['GET', 'HEAD', 'OPTIONS'].includes(request.method.toUpperCase())) {
    return { user, response: jsonResponse({ ok: false, error: 'Tu cuenta solo tiene permiso de consulta.' }, 403) };
  }
  return { user };
}

module.exports = {
  SESSION_COOKIE,
  authorizeApiRequest,
  getRequestUser,
  getUserForSessionToken,
  getSessionTtlMs,
  handleAuthRequest,
  hashPassword,
  normalizeEmail,
  validatePassword
};
