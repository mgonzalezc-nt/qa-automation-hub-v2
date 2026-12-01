import { forwardLegacyRequest } from '../../lib/legacy-adapter';

const auth = require('../../lib/auth.js') as {
  authorizeApiRequest: (request: Request) => Promise<{ response?: Response }>;
};

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const revalidate = 0;

// Autoriza la petición de evidencias antes de reenviarla al backend heredado.
async function handleEvidenceRequest(request: Request) {
  try {
    const access = await auth.authorizeApiRequest(request);
    if (access.response) return access.response;
  } catch (error) {
    console.error('[Auth] No se pudo validar el acceso a evidencias:', error);
    return Response.json(
      { ok: false, error: 'No se pudo validar el acceso. Comprueba PostgreSQL y la configuración.' },
      { status: 503 }
    );
  }
  return forwardLegacyRequest(request);
}

export const GET = handleEvidenceRequest;
export const HEAD = handleEvidenceRequest;
