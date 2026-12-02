import { query } from '../../../database';
import { normalizeDashboardPreferences } from '../../../dashboardPreferences';

const auth = require('../../lib/auth.js') as {
  getRequestUser: (request: Request) => Promise<{ id: string } | null>;
};

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function jsonResponse(payload: unknown, status = 200) {
  return Response.json(payload, {
    status,
    headers: { 'Cache-Control': 'no-store' }
  });
}

async function getAuthenticatedUser(request: Request) {
  const user = await auth.getRequestUser(request);
  return user ? { user } : { response: jsonResponse({ ok: false, error: 'Inicia sesión para continuar.' }, 401) };
}

export async function GET(request: Request) {
  let access: Awaited<ReturnType<typeof getAuthenticatedUser>>;
  try {
    access = await getAuthenticatedUser(request);
  } catch (error) {
    console.error('[Dashboard] No se pudo validar la sesión:', error);
    return jsonResponse({ ok: false, error: 'No se pudo validar el acceso.' }, 503);
  }
  if ('response' in access) return access.response;

  try {
    const result = await query(
      `SELECT visible_card_ids AS "visibleCardIds", card_order AS "cardOrder"
       FROM app_user_dashboard_preferences
       WHERE user_id = $1`,
      [access.user.id]
    );
    if (!result.rowCount) return jsonResponse({ ok: true, preferences: null });

    const preferences = normalizeDashboardPreferences(result.rows[0]);
    if (!preferences) {
      console.error('[Dashboard] Preferencias guardadas no válidas para el usuario autenticado.');
      return jsonResponse({ ok: false, error: 'Las preferencias guardadas del dashboard no son válidas.' }, 500);
    }
    return jsonResponse({ ok: true, preferences });
  } catch (error) {
    console.error('[Dashboard] Error cargando preferencias:', error);
    return jsonResponse({ ok: false, error: 'No se pudieron cargar las preferencias del dashboard.' }, 503);
  }
}

export async function PUT(request: Request) {
  let access: Awaited<ReturnType<typeof getAuthenticatedUser>>;
  try {
    access = await getAuthenticatedUser(request);
  } catch (error) {
    console.error('[Dashboard] No se pudo validar la sesión:', error);
    return jsonResponse({ ok: false, error: 'No se pudo validar el acceso.' }, 503);
  }
  if ('response' in access) return access.response;

  let rawBody: string;
  try {
    rawBody = await request.text();
  } catch {
    return jsonResponse({ ok: false, error: 'No se pudo leer la solicitud.' }, 400);
  }
  if (rawBody.length > 16 * 1024) {
    return jsonResponse({ ok: false, error: 'Las preferencias superan el tamaño permitido.' }, 413);
  }

  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return jsonResponse({ ok: false, error: 'El cuerpo de la solicitud debe ser JSON válido.' }, 400);
  }
  const preferences = normalizeDashboardPreferences(body);
  if (!preferences) {
    return jsonResponse({ ok: false, error: 'La selección u orden de tarjetas no es válido.' }, 400);
  }

  try {
    await query(
      `INSERT INTO app_user_dashboard_preferences (user_id, visible_card_ids, card_order, updated_at)
       VALUES ($1, $2::jsonb, $3::jsonb, now())
       ON CONFLICT (user_id)
       DO UPDATE SET
         visible_card_ids = EXCLUDED.visible_card_ids,
         card_order = EXCLUDED.card_order,
         updated_at = now()`,
      [access.user.id, JSON.stringify(preferences.visibleCardIds), JSON.stringify(preferences.cardOrder)]
    );
    return jsonResponse({ ok: true, preferences });
  } catch (error) {
    console.error('[Dashboard] Error guardando preferencias:', error);
    return jsonResponse({ ok: false, error: 'No se pudieron guardar las preferencias del dashboard.' }, 503);
  }
}
