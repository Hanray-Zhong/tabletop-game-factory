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
import type { AuthService } from './auth-service.js';

export interface AuthRouteContext {
  authService: AuthService;
  resolveRemoteAddress: (req: IncomingMessage) => string | undefined;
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
          sendJsonError(res, 403, 'FORBIDDEN_ORIGIN', 'Cross-origin request rejected');
          return true;
        }
        const rawBody = asObjectRecord(await readJsonBody(req));
        if (!rawBody) {
          sendJsonError(res, 400, 'INVALID_INPUT', 'Expected JSON object body');
          return true;
        }
        const result = ctx.authService.register({
          username: rawBody.username,
          password: rawBody.password,
          nickname: rawBody.nickname,
        });
        if (!result.ok) {
          sendJsonError(res, result.status, result.code, result.message);
          return true;
        }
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
          sendJsonError(res, 403, 'FORBIDDEN_ORIGIN', 'Cross-origin request rejected');
          return true;
        }
        const rawBody = asObjectRecord(await readJsonBody(req));
        if (!rawBody) {
          sendJsonError(res, 400, 'INVALID_CREDENTIALS', 'Invalid username or password');
          return true;
        }
        const result = ctx.authService.login({
          username: rawBody.username,
          password: rawBody.password,
        });
        if (!result.ok) {
          sendJsonError(res, result.status, result.code, result.message);
          return true;
        }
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
          sendJsonError(res, 403, 'FORBIDDEN_ORIGIN', 'Cross-origin request rejected');
          return true;
        }
        const token = extractSessionToken(req);
        ctx.authService.logout(token);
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
        sendJsonError(res, 401, 'UNAUTHORIZED', 'Authentication required');
        return true;
      }
      if (!isSameOriginRequest(req)) {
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
        },
        isLoopback,
      );
      if (!updated.ok) {
        sendJsonError(res, updated.status, updated.code, updated.message);
        return true;
      }
      sendJson(res, 200, { user: updated.data });
      return true;
    }
  } catch (err) {
    if (err instanceof HttpBodyError) {
      sendJsonError(res, err.status, err.code, err.message);
      return true;
    }
    const detail = err instanceof Error ? err.message : String(err);
    sendJsonError(res, 500, 'INTERNAL_ERROR', detail);
    return true;
  }

  return false;
}
