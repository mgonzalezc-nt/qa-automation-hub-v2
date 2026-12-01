import { Buffer } from 'node:buffer';
import { Readable, PassThrough } from 'node:stream';

type LegacyRequest = Readable & {
  method: string;
  url: string;
  headers: Record<string, string>;
};

type LegacyResponse = PassThrough & {
  writeHead: (
    statusCode: number,
    headers?: Record<string, string | number>
  ) => LegacyResponse;
};

type LegacyRuntime = {
  handleAppRequest: (request: LegacyRequest, response: LegacyResponse) => Promise<void>;
};

const legacyRuntime = require('../../server.js') as LegacyRuntime;

// Adapta una petición web de Next al backend heredado y devuelve su respuesta.
export async function forwardLegacyRequest(request: Request): Promise<Response> {
  const requestUrl = new URL(request.url);
  const wantsGenerationEvents =
    request.method === 'POST' &&
    requestUrl.pathname === '/api/test-plans/generate-from-pbi' &&
    request.headers.get('accept')?.includes('text/event-stream');
  const body = request.method === 'GET' || request.method === 'HEAD'
    ? Buffer.alloc(0)
    : Buffer.from(await request.arrayBuffer());
  const incoming = Object.assign(
    Readable.from(body.length ? [body] : []),
    {
      method: request.method,
      url: `${requestUrl.pathname}${requestUrl.search}`,
      headers: Object.fromEntries(request.headers)
    }
  );
  const outgoing = new PassThrough() as LegacyResponse;
  const responseHeaders = new Headers();
  const chunks: Buffer[] = [];
  let statusCode = 200;

  outgoing.writeHead = (status, headers = {}) => {
    statusCode = status;
    for (const [name, value] of Object.entries(headers)) {
      responseHeaders.set(name, String(value));
    }
    return outgoing;
  };
  if (wantsGenerationEvents) {
    let streamClosed = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        outgoing.on('data', chunk => {
          if (!streamClosed) {
            controller.enqueue(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          }
        });
        outgoing.once('end', () => {
          if (!streamClosed) {
            streamClosed = true;
            controller.close();
          }
        });
        outgoing.once('error', error => {
          if (!streamClosed) {
            streamClosed = true;
            controller.error(error);
          }
        });
      },
      cancel() {
        streamClosed = true;
        outgoing.destroy();
      }
    });

    void legacyRuntime.handleAppRequest(incoming, outgoing).catch(error => {
      console.error('Error en el flujo de generación de Test Plan:', error);
      if (!outgoing.destroyed && !outgoing.writableEnded) {
        outgoing.end(`data: ${JSON.stringify({ type: 'error', error: 'Error interno generando Test Plan' })}\n\n`);
      }
    });
    return new Response(stream, {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'X-Accel-Buffering': 'no'
      }
    });
  }

  outgoing.on('data', chunk => {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  });

  const responseFinished = new Promise<void>((resolve, reject) => {
    outgoing.once('finish', resolve);
    outgoing.once('error', reject);
  });

  try {
    await legacyRuntime.handleAppRequest(incoming, outgoing);
    await responseFinished;
    return new Response(Buffer.concat(chunks), {
      status: statusCode,
      headers: responseHeaders
    });
  } catch (error) {
    outgoing.destroy();
    console.error('Error en el adaptador de API heredada:', error);
    return Response.json(
      { ok: false, error: 'Error interno del servidor' },
      { status: 500 }
    );
  }
}
