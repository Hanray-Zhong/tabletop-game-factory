import type { IncomingMessage, ServerResponse } from 'node:http';
import { handleAuthRoutes } from './auth/auth-routes.js';
import type { AuthService } from './auth/auth-service.js';
import { parseRawApiRoute, sendJsonError } from './http-helpers.js';
import { handleLocalPacksRoutes } from './local-packs.js';
import { serveStaticOrSpa } from './static-files.js';

export interface HttpApiHandlerOptions {
  authService: AuthService;
  staticDir?: string;
  resolveRemoteAddress: (req: IncomingMessage) => string | undefined;
}

function sendHealthResponse(req: IncomingMessage, res: ServerResponse): void {
  const method = req.method ?? 'GET';
  if (method !== 'GET' && method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'Method Not Allowed' }));
    return;
  }
  const body = JSON.stringify({ ok: true });
  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(method === 'HEAD' ? undefined : body);
}

/**
 * Creates the HTTP request handler routing /health, /api/auth/*, /api/profile, /api/local-packs/*, and staticDir.
 */
export function createHttpRequestHandler(
  options: HttpApiHandlerOptions,
): (req: IncomingMessage, res: ServerResponse) => void {
  return (req: IncomingMessage, res: ServerResponse) => {
    void (async () => {
      const parsedRoute = parseRawApiRoute(req.url);
      if (parsedRoute === null) {
        sendJsonError(res, 400, 'BAD_REQUEST', 'Invalid URL encoding');
        return;
      }

      const { segments, searchParams } = parsedRoute;
      if (segments.length === 1 && segments[0] === 'health') {
        sendHealthResponse(req, res);
        return;
      }

      if (segments[0] === 'api') {
        const handledAuth = await handleAuthRoutes(segments, req, res, {
          authService: options.authService,
          resolveRemoteAddress: options.resolveRemoteAddress,
        });
        if (handledAuth) return;

        const handledLocalPacks = await handleLocalPacksRoutes(
          segments,
          searchParams,
          req,
          res,
          {
            authService: options.authService,
            resolveRemoteAddress: options.resolveRemoteAddress,
          },
        );
        if (handledLocalPacks) return;

        sendJsonError(res, 404, 'NOT_FOUND', 'API endpoint not found');
        return;
      }

      if (!options.staticDir) {
        res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'Not Found' }));
        return;
      }

      await serveStaticOrSpa(options.staticDir, req, res);
    })().catch((err) => {
      if (!res.headersSent) {
        const detail = err instanceof Error ? err.message : 'Internal Server Error';
        sendJsonError(res, 500, 'INTERNAL_ERROR', detail);
      }
    });
  };
}
