import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { handleAuthRoutes } from './auth/auth-routes.js';
import type { AuthService } from './auth/auth-service.js';
import {
  getResponseErrorCode,
  parseRawApiRoute,
  sendJsonError,
} from './http-helpers.js';
import { handleLocalPacksRoutes } from './local-packs.js';
import type { ModManager } from './mods/mod-manager.js';
import { handleModsRoutes } from './mods/mod-routes.js';
import {
  SlidingWindowClientLogLimiter,
  handleClientLogsRoutes,
} from './logging/client-logs-route.js';
import type { JsonlLogger } from './logging/jsonl-logger.js';
import {
  logHttpApiRequest,
  logHttpUnhandledError,
  resolvePlaytestScenariosEnabled,
} from './logging/server-log-helpers.js';
import { serveStaticOrSpa } from './static-files.js';

export interface HttpApiHandlerOptions {
  authService: AuthService;
  modManager?: ModManager;
  staticDir?: string;
  resolveRemoteAddress: (req: IncomingMessage) => string | undefined;
  logger?: JsonlLogger;
  rateLimiter?: SlidingWindowClientLogLimiter;
  playtestScenariosEnabled?: boolean;
  now?: () => Date;
}

function sendHealthResponse(
  req: IncomingMessage,
  res: ServerResponse,
  playtestScenariosEnabled: boolean,
): void {
  const method = req.method ?? 'GET';
  if (method !== 'GET' && method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'Method Not Allowed' }));
    return;
  }
  const body = JSON.stringify({ ok: true, playtestScenariosEnabled });
  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(method === 'HEAD' ? undefined : body);
}

function extractSafeRawPathname(rawUrl: string | undefined): string {
  const raw = rawUrl ?? '/';
  const queryIdx = raw.indexOf('?');
  return queryIdx >= 0 ? raw.slice(0, queryIdx) : raw;
}

/**
 * Creates the HTTP request handler routing /health, /api/auth/*, /api/profile, /api/local-packs/*, /api/client-logs, and staticDir.
 */
export function createHttpRequestHandler(
  options: HttpApiHandlerOptions,
): (req: IncomingMessage, res: ServerResponse) => void {
  const rateLimiter = options.rateLimiter ?? new SlidingWindowClientLogLimiter();
  const playtestScenariosEnabled = resolvePlaytestScenariosEnabled(
    options.playtestScenariosEnabled,
  );

  return (req: IncomingMessage, res: ServerResponse) => {
    const requestId = `req_${crypto.randomBytes(6).toString('hex')}`;
    const startedAt = performance.now();
    const method = (req.method ?? 'GET').toUpperCase();
    res.setHeader('X-Request-Id', requestId);

    void (async () => {
      const parsedRoute = parseRawApiRoute(req.url);
      if (parsedRoute === null) {
        sendJsonError(res, 400, 'BAD_REQUEST', 'Invalid URL encoding');
        if (extractSafeRawPathname(req.url).startsWith('/api')) {
          logHttpApiRequest(options.logger, {
            requestId,
            method,
            pathname: '/api/<invalid>',
            statusCode: 400,
            durationMs: Math.max(0, Math.round((performance.now() - startedAt) * 100) / 100),
            errorCode: 'BAD_REQUEST',
          });
        }
        return;
      }

      const { segments, searchParams } = parsedRoute;
      if (segments.length === 1 && segments[0] === 'health') {
        sendHealthResponse(req, res, playtestScenariosEnabled);
        return;
      }

      if (segments[0] === 'api') {
        const pathname = `/${segments.join('/')}`;
        const finalizeApiLog = (): void => {
          logHttpApiRequest(options.logger, {
            requestId,
            method,
            pathname,
            statusCode: res.statusCode,
            durationMs: Math.max(0, Math.round((performance.now() - startedAt) * 100) / 100),
            errorCode: getResponseErrorCode(res),
          });
        };

        try {
          const handledClientLogs = await handleClientLogsRoutes(segments, req, res, {
            logger: options.logger,
            resolveRemoteAddress: options.resolveRemoteAddress,
            rateLimiter,
            requestId,
            now: options.now,
          });
          if (handledClientLogs) {
            finalizeApiLog();
            return;
          }

          const handledAuth = await handleAuthRoutes(segments, req, res, {
            authService: options.authService,
            resolveRemoteAddress: options.resolveRemoteAddress,
            logger: options.logger,
            requestId,
            onLocalModsDirChanged: options.modManager
              ? async (nextDir) => {
                  await options.modManager!.setModsDir(nextDir);
                }
              : undefined,
            onLoopbackLogout: options.modManager
              ? async () => {
                  await options.modManager!.setModsDir(null);
                }
              : undefined,
          });
          if (handledAuth) {
            finalizeApiLog();
            return;
          }

          if (options.modManager) {
            const handledMods = await handleModsRoutes(segments, searchParams, req, res, {
              modManager: options.modManager,
              authService: options.authService,
              resolveRemoteAddress: options.resolveRemoteAddress,
              logger: options.logger,
              requestId,
            });
            if (handledMods) {
              finalizeApiLog();
              return;
            }
          }

          const handledLocalPacks = await handleLocalPacksRoutes(
            segments,
            searchParams,
            req,
            res,
            {
              authService: options.authService,
              resolveRemoteAddress: options.resolveRemoteAddress,
              logger: options.logger,
              requestId,
            },
          );
          if (handledLocalPacks) {
            finalizeApiLog();
            return;
          }

          sendJsonError(res, 404, 'NOT_FOUND', 'API endpoint not found');
          finalizeApiLog();
        } catch (err) {
          logHttpUnhandledError(options.logger, {
            requestId,
            method,
            pathname,
            error: err,
          });
          if (!res.headersSent) {
            const detail = err instanceof Error ? err.message : 'Internal Server Error';
            sendJsonError(res, 500, 'INTERNAL_ERROR', detail);
          }
          finalizeApiLog();
        }
        return;
      }

      if (!options.staticDir) {
        res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'Not Found' }));
        return;
      }

      await serveStaticOrSpa(options.staticDir, req, res);
    })().catch((err) => {
      const rawPath = extractSafeRawPathname(req.url);
      logHttpUnhandledError(options.logger, {
        requestId,
        method,
        pathname: rawPath,
        error: err,
      });
      if (!res.headersSent) {
        const detail = err instanceof Error ? err.message : 'Internal Server Error';
        sendJsonError(res, 500, 'INTERNAL_ERROR', detail);
      }
    });
  };
}
