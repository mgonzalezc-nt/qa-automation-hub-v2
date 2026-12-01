import { forwardLegacyRequest } from '../../lib/legacy-adapter';

const auth = require('../../lib/auth.js') as {
  authorizeApiRequest: (request: Request) => Promise<{ response?: Response }>;
  handleAuthRequest: (request: Request) => Promise<Response>;
};

const generationDiagnosticPath = '/api/diagnostics/test-plan-generation';
const generationDiagnosticEvents = new Set([
  'open:start',
  'open:aborted',
  'open:complete',
  'modal:dom-mounted',
  'modal:layout-ready',
  'modal:close-requested',
  'modal:close-complete',
  'modal:closed-by-external-handler',
  'sources:initialized',
  'credentials:resolved',
  'request:start',
  'request:complete',
  'request:error',
  'initializer:start',
  'initializer:complete',
  'initializer:error',
  'interaction:pointerdown',
  'interaction:click',
  'scroll',
  'jira:metadata-summary',
  'jira:metadata-error',
  'jira:qas-options-summary',
  'jira:qas-options-error',
  'jira:qas-issues-summary',
  'jira:qas-issues-error',
  'jira:qas-issues-stale-error',
  'confluence:projects-summary',
  'confluence:projects-error',
  'jira:issue-list-summary',
  'jira:issue-list-error'
]);
const generationDiagnosticDetailKeys = new Set([
  'path', 'htmlCharacters', 'modalFound', 'readyState', 'windowScrollY',
  'documentScrollTop', 'modalScrollTop', 'modalBodyScrollTop', 'modal',
  'modalContent', 'modalBody', 'closeButton', 'closeButtonHitTest',
  'cancelButton', 'cancelButtonHitTest', 'method', 'url', 'status', 'ok',
  'durationMs', 'message', 'source', 'baseUrlAvailable', 'userEmailAvailable',
  'apiTokenAvailable', 'trusted', 'x', 'y', 'isOpenTrigger', 'isModalOpen',
  'insideModal', 'target', 'hitTest', 'projectCount', 'issueTypeCount',
  'componentCount', 'versionCount', 'epicCount', 'userCount', 'issueCount',
  'total', 'requestId', 'name', 'sourceCount', 'reason', 'wasOpen', 'isOpen',
  'tag', 'id', 'className', 'display', 'visibility', 'pointerEvents', 'zIndex',
  'rect', 'scrollTop', 'scrollHeight', 'clientHeight', 'left', 'top', 'width',
  'height'
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sanitizeGenerationDiagnosticValue(value: unknown, key = '', depth = 0): unknown {
  if (typeof value === 'string') {
    let sanitized = value
      .slice(0, 240)
      .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[email]')
      .replace(/\b(password|api[_\s-]?token|authorization|bearer)\s*[:=]\s*[^,\s]+/gi, '$1=[redacted]')
      .replace(/\b[A-Za-z0-9_-]{32,}\b/g, '[redacted-token]');
    if (key === 'url' && !/^\/api\/(?:jira-explorer\/(?:defaults|metadata|qas-generation-options|qas-generation-issues|list)|test-plans\/confluence-projects)$/.test(sanitized)) {
      sanitized = '[unapproved-url]';
    }
    return sanitized;
  }
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'boolean') return value;
  if (!isRecord(value) || depth >= 3) return undefined;

  const sanitized: Record<string, unknown> = {};
  for (const [nestedKey, nestedValue] of Object.entries(value)) {
    if (!generationDiagnosticDetailKeys.has(nestedKey)) continue;
    const safeValue = sanitizeGenerationDiagnosticValue(nestedValue, nestedKey, depth + 1);
    if (safeValue !== undefined) sanitized[nestedKey] = safeValue;
  }
  return sanitized;
}

async function handleGenerationDiagnosticRequest(request: Request) {
  if (request.method !== 'POST') {
    return Response.json({ ok: false, error: 'Method not allowed' }, { status: 405, headers: { Allow: 'POST' } });
  }
  const origin = request.headers.get('origin');
  if (origin && origin !== new URL(request.url).origin) {
    return Response.json({ ok: false, error: 'Origin not allowed' }, { status: 403 });
  }

  let rawBody: string;
  try {
    rawBody = await request.text();
  } catch {
    return Response.json({ ok: false, error: 'Invalid diagnostic payload' }, { status: 400 });
  }
  if (rawBody.length > 64 * 1024) {
    return Response.json({ ok: false, error: 'Diagnostic payload too large' }, { status: 413 });
  }

  let payload: unknown;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return Response.json({ ok: false, error: 'Invalid diagnostic payload' }, { status: 400 });
  }
  if (!isRecord(payload) || !Array.isArray(payload.entries)) {
    return Response.json({ ok: false, error: 'Invalid diagnostic payload' }, { status: 400 });
  }

  const entries = payload.entries.slice(0, 40);
  let accepted = 0;
  let rejected = payload.entries.length - entries.length;
  for (const entry of entries) {
    if (!isRecord(entry) || typeof entry.event !== 'string' || !generationDiagnosticEvents.has(entry.event)) {
      rejected += 1;
      continue;
    }
    const details = sanitizeGenerationDiagnosticValue(entry.details);
    process.stdout.write(`[TP-GENERATION][browser] ${JSON.stringify({
      receivedAt: new Date().toISOString(),
      event: entry.event,
      details
    })}\n`);
    accepted += 1;
  }
  if (rejected) console.warn('[TP-GENERATION][browser] Rejected diagnostic entries:', rejected);
  return Response.json(
    { ok: true, accepted, rejected },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}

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
    if (access.response) {
      if (pathname === generationDiagnosticPath) {
        process.stdout.write(`[TP-GENERATION][server] diagnostic request rejected (${access.response.status})\n`);
      }
      return access.response;
    }
  } catch (error) {
    console.error('[Auth] No se pudo validar la sesión:', error);
    if (pathname === generationDiagnosticPath) {
      process.stdout.write('[TP-GENERATION][server] diagnostic request failed authorization\n');
    }
    return Response.json(
      { ok: false, error: 'No se pudo validar el acceso. Comprueba PostgreSQL y la configuración.' },
      { status: 503 }
    );
  }

  if (pathname === generationDiagnosticPath) {
    return handleGenerationDiagnosticRequest(request);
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
