import { forwardLegacyRequest } from '../../lib/legacy-adapter';

const auth = require('../../lib/auth.js') as {
  authorizeApiRequest: (request: Request) => Promise<{ response?: Response }>;
  handleAuthRequest: (request: Request) => Promise<Response>;
};

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const revalidate = 0;

// Aplica autenticación y deriva la petición al endpoint correspondiente.
async function handleRequest(request: Request) {
  const { pathname } = new URL(request.url);
  if (pathname.startsWith('/api/auth/') || pathname === '/api/users' || pathname.startsWith('/api/users/')) {
    try {
      return await auth.handleAuthRequest(request);
    } catch (error) {
      if (error instanceof Error && 'statusCode' in error && error.statusCode === 400) {
        return Response.json({ ok: false, error: error.message }, { status: 400 });
      }
      console.error('[Auth] Error procesando solicitud:', error);
      return Response.json(
        { ok: false, error: 'No se pudo completar la operación de usuarios. Comprueba PostgreSQL y la configuración.' },
        { status: 503 }
      );
    }
  }

  try {
    const access = await auth.authorizeApiRequest(request);
    if (access.response) return access.response;
  } catch (error) {
    console.error('[Auth] No se pudo validar la sesión:', error);
    return Response.json(
      { ok: false, error: 'No se pudo validar el acceso. Comprueba PostgreSQL y la configuración.' },
      { status: 503 }
    );
  }

  return forwardLegacyRequest(request);
}

export const GET = handleRequest;
export const HEAD = handleRequest;
export const POST = handleRequest;
export const PUT = handleRequest;
export const PATCH = handleRequest;
export const DELETE = handleRequest;
export const OPTIONS = handleRequest;
