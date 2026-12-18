import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  HttpBodyError,
  buildClearedSessionCookieHeader,
  buildSessionCookieHeader,
  extractSessionToken,
  isLoopbackAddress,
  isSameOriginRequest,
  readJsonBody,
  sendJson,
  sendJsonError,
} from '../http-helpers.js';
import type { JsonlLogger } from '../logging/jsonl-logger.js';
import { logAuthEvent } from '../logging/server-log-helpers.js';
import type { AuthService } from './auth-service.js';

export interface AuthRouteContext {
  authService: AuthService;
  resolveRemoteAddress: (req: IncomingMessage) => string | undefined;
  logger?: JsonlLogger;
  requestId?: string;
  onLocalModsDirChanged?: (nextDir: string | null) => Promise<void>;
  onLoopbackLogout?: () => Promise<void>;
}

function asObjectRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

/**
 * Handles /api/auth/* and /api/profile endpoints. Returns true if the request matched.
 */
export async function handleAuthRoutes(
  segments: string[],
  req: IncomingMessage,
  res: ServerResponse,
  ctx: AuthRouteContext,
): Promise<boolean> {
  if (segments[0] !== 'api') return false;

  const method = (req.method ?? 'GET').toUpperCase();
  const requestId = ctx.requestId ?? '';

  try {
    if (segments[1] === 'auth' && segments.length === 3) {
      const action = segments[2];

      if (action === 'me') {
        if (method !== 'GET') {
          sendJsonError(res, 405, 'METHOD_NOT_ALLOWED', 'Method Not Allowed');
          return true;
        }
        const token = extractSessionToken(req);
        const user = ctx.authService.getUserBySessionToken(token);
        sendJson(res, 200, { user });
        return true;
      }

      if (action === 'register') {
        if (method !== 'POST') {
          sendJsonError(res, 405, 'METHOD_NOT_ALLOWED', 'Method Not Allowed');
          return true;
        }
        if (!isSameOriginRequest(req)) {
          logAuthEvent(ctx.logger, {
            event: 'auth.denied',
            requestId,
            errorCode: 'FORBIDDEN_ORIGIN',
            message: 'Register rejected due to cross-origin request',
            meta: { action: 'register' },
          });
          sendJsonError(res, 403, 'FORBIDDEN_ORIGIN', 'Cross-origin request rejected');
          return true;
        }
        const rawBody = asObjectRecord(await readJsonBody(req));
        if (!rawBody) {
          logAuthEvent(ctx.logger, {
            event: 'auth.denied',
            requestId,
            errorCode: 'INVALID_INPUT',
            message: 'Register rejected: expected JSON object body',
            meta: { action: 'register' },
          });
          sendJsonError(res, 400, 'INVALID_INPUT', 'Expected JSON object body');
          return true;
        }
        const result = ctx.authService.register({
          username: rawBody.username,
          password: rawBody.password,
          nickname: rawBody.nickname,
        });
        if (!result.ok) {
          logAuthEvent(ctx.logger, {
            event: 'auth.denied',
            requestId,
            errorCode: result.code,
            message: `Register denied (${result.code})`,
            meta: { action: 'register', statusCode: result.status },
          });
          sendJsonError(res, result.status, result.code, result.message);
          return true;
        }
        logAuthEvent(ctx.logger, {
          event: 'auth.register',
          requestId,
          message: `Registered account ${result.data.username}`,
          meta: { userId: result.data.id, username: result.data.username },
        });
        sendJson(
          res,
          201,
          { user: result.data },
          result.sessionToken
            ? { 'Set-Cookie': buildSessionCookieHeader(result.sessionToken) }
            : undefined,
        );
        return true;
      }

      if (action === 'login') {
        if (method !== 'POST') {
          sendJsonError(res, 405, 'METHOD_NOT_ALLOWED', 'Method Not Allowed');
          return true;
        }
        if (!isSameOriginRequest(req)) {
          logAuthEvent(ctx.logger, {
            event: 'auth.denied',
            requestId,
            errorCode: 'FORBIDDEN_ORIGIN',
            message: 'Login rejected due to cross-origin request',
            meta: { action: 'login' },
          });
          sendJsonError(res, 403, 'FORBIDDEN_ORIGIN', 'Cross-origin request rejected');
          return true;
        }
        const rawBody = asObjectRecord(await readJsonBody(req));
        if (!rawBody) {
          logAuthEvent(ctx.logger, {
            event: 'auth.denied',
            requestId,
            errorCode: 'INVALID_CREDENTIALS',
            message: 'Login rejected: expected JSON object body',
            meta: { action: 'login', statusCode: 400 },
          });
          sendJsonError(res, 400, 'INVALID_CREDENTIALS', 'Invalid username or password');
          return true;
        }
        const result = ctx.authService.login({
          username: rawBody.username,
          password: rawBody.password,
        });
        if (!result.ok) {
          logAuthEvent(ctx.logger, {
            event: 'auth.denied',
            requestId,
            errorCode: result.code,
            message: `Login denied (${result.code})`,
            meta: { action: 'login', statusCode: result.status },
          });
          sendJsonError(res, result.status, result.code, result.message);
          return true;
        }
        logAuthEvent(ctx.logger, {
          event: 'auth.login',
          requestId,
          message: `User ${result.data.username} logged in`,
          meta: { userId: result.data.id, username: result.data.username },
        });
        sendJson(
          res,
          200,
          { user: result.data },
          result.sessionToken
            ? { 'Set-Cookie': buildSessionCookieHeader(result.sessionToken) }
            : undefined,
        );
        return true;
      }

      if (action === 'logout') {
        if (method !== 'POST') {
          sendJsonError(res, 405, 'METHOD_NOT_ALLOWED', 'Method Not Allowed');
          return true;
        }
        if (!isSameOriginRequest(req)) {
          logAuthEvent(ctx.logger, {
            event: 'auth.denied',
            requestId,
            errorCode: 'FORBIDDEN_ORIGIN',
            message: 'Logout rejected due to cross-origin request',
            meta: { action: 'logout' },
          });
          sendJsonError(res, 403, 'FORBIDDEN_ORIGIN', 'Cross-origin request rejected');
          return true;
        }
        const token = extractSessionToken(req);
        const loggedOutUser = token ? ctx.authService.getUserBySessionToken(token) : null;
        ctx.authService.logout(token);
        if (loggedOutUser && isLoopbackAddress(ctx.resolveRemoteAddress(req)) && ctx.onLoopbackLogout) {
          await ctx.onLoopbackLogout();
        }
        logAuthEvent(ctx.logger, {
          event: 'auth.logout',
          requestId,
          message: 'User session logged out',
          meta: { hadSession: Boolean(token) },
        });
        sendJson(res, 200, { ok: true }, { 'Set-Cookie': buildClearedSessionCookieHeader() });
        return true;
      }
    }

    if (segments[1] === 'profile' && segments.length === 2) {
      if (method !== 'PATCH') {
        sendJsonError(res, 405, 'METHOD_NOT_ALLOWED', 'Method Not Allowed');
        return true;
      }
      const token = extractSessionToken(req);
      const user = ctx.authService.getUserBySessionToken(token);
      if (!user) {
        logAuthEvent(ctx.logger, {
          event: 'auth.denied',
          requestId,
          errorCode: 'UNAUTHORIZED',
          message: 'Profile update rejected: unauthenticated',
          meta: { action: 'profile' },
        });
        sendJsonError(res, 401, 'UNAUTHORIZED', 'Authentication required');
        return true;
      }
      if (!isSameOriginRequest(req)) {
        logAuthEvent(ctx.logger, {
          event: 'auth.denied',
          requestId,
          errorCode: 'FORBIDDEN_ORIGIN',
          message: 'Profile update rejected due to cross-origin request',
          meta: { action: 'profile', userId: user.id },
        });
        sendJsonError(res, 403, 'FORBIDDEN_ORIGIN', 'Cross-origin request rejected');
        return true;
      }

      const rawBody = asObjectRecord(await readJsonBody(req));
      if (!rawBody) {
        sendJsonError(res, 400, 'INVALID_INPUT', 'Expected JSON object body');
        return true;
      }

      const isLoopback = isLoopbackAddress(ctx.resolveRemoteAddress(req));
      const updated = ctx.authService.updateProfile(
        user.id,
        {
          nickname: rawBody.nickname,
          localPacksDir: rawBody.localPacksDir,
          localModsDir: rawBody.localModsDir,
        },
        isLoopback,
      );
      if (!updated.ok) {
        logAuthEvent(ctx.logger, {
          event: 'auth.denied',
          requestId,
          errorCode: updated.code,
          message: `Profile update denied (${updated.code})`,
          meta: { action: 'profile', userId: user.id, statusCode: updated.status },
        });
        sendJsonError(res, updated.status, updated.code, updated.message);
        return true;
      }
      if (isLoopback && rawBody.localModsDir !== undefined && ctx.onLocalModsDirChanged) {
        await ctx.onLocalModsDirChanged(updated.data.localModsDir);
      }
      sendJson(res, 200, { user: updated.data });
      return true;
    }
  } catch (err) {
    if (err instanceof HttpBodyError) {
      logAuthEvent(ctx.logger, {
        event: 'auth.denied',
        requestId,
        errorCode: err.code,
        message: err.message,
        meta: { statusCode: err.status },
      });
      sendJsonError(res, err.status, err.code, err.message);
      return true;
    }
    const detail = err instanceof Error ? err.message : String(err);
    sendJsonError(res, 500, 'INTERNAL_ERROR', detail);
    return true;
  }

  return false;
}
