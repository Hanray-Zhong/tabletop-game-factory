import type { IncomingMessage, ServerResponse } from 'node:http';
import { DEFAULT_MAX_TGM_ARCHIVE_BYTES, TgmValidationError } from '@factory/asset-kit';
import type { AuthService } from '../auth/auth-service.js';
import {
  HttpBodyError,
  extractSessionToken,
  isLoopbackAddress,
  isSameOriginRequest,
  readRawBody,
  sendJson,
  sendJsonError,
} from '../http-helpers.js';
import type { JsonlLogger } from '../logging/jsonl-logger.js';
import { logModsEvent } from '../logging/server-log-helpers.js';
import { ModsHttpError, assertValidModGameId } from './mod-fs.js';
import type { ModClientEntryKey, ModManager } from './mod-manager.js';

export interface ModsRouteContext {
  modManager: ModManager;
  authService: AuthService;
  resolveRemoteAddress: (req: IncomingMessage) => string | undefined;
  logger?: JsonlLogger;
  requestId?: string;
}

const CLIENT_ENTRY_ROUTE_MAP: Readonly<Record<string, ModClientEntryKey>> = {
  'app.mjs': 'app',
  'prototype.mjs': 'prototype',
  'preview.mjs': 'preview',
  'public-summary.json': 'publicSummary',
};

/**
 * Handles /api/mods/* endpoints:
 * - GET /api/mods (public catalog; server modsDir exposed only to loopback authenticated users)
 * - GET /api/mods/:gameId/client/:entryName (public read for host & online room friends; never exposes rules.mjs or .tgp)
 * - POST /api/mods/import (strictly loopback + auth + Same-Origin CSRF)
 * - POST /api/mods/rescan (strictly loopback + auth + Same-Origin CSRF)
 * - DELETE /api/mods/:gameId (strictly loopback + auth + Same-Origin CSRF)
 */
export async function handleModsRoutes(
  segments: string[],
  searchParams: URLSearchParams,
  req: IncomingMessage,
  res: ServerResponse,
  ctx: ModsRouteContext,
): Promise<boolean> {
  if (segments[0] !== 'api' || segments[1] !== 'mods') {
    return false;
  }

  const method = (req.method ?? 'GET').toUpperCase();
  const requestId = ctx.requestId ?? '';
  const tail = segments.slice(2);

  const sendModError = (
    status: number,
    code: string,
    message: string,
    gameId?: string,
  ): true => {
    logModsEvent(ctx.logger, {
      event: 'mods.error',
      requestId,
      level: status >= 500 ? 'error' : 'warn',
      gameId,
      errorCode: code,
      message,
    });
    sendJsonError(res, status, code, message);
    return true;
  };

  try {
    if (tail.some((seg) => seg === '.' || seg === '..' || seg.includes('..'))) {
      return sendModError(403, 'FORBIDDEN_PATH', 'Path traversal rejected');
    }

    const isLoopback = isLoopbackAddress(ctx.resolveRemoteAddress(req));
    const user = ctx.authService.getUserBySessionToken(extractSessionToken(req));

    // Sync active modsDir strictly to the logged-in loopback user's preference (resetting to default when null).
    if (isLoopback && user) {
      if (user.localModsDir) {
        if (user.localModsDir !== ctx.modManager.getModsDir()) {
          await ctx.modManager.setModsDir(user.localModsDir);
        }
      } else if (ctx.modManager.isUsingCustomDir()) {
        await ctx.modManager.setModsDir(null);
      }
    }

    // GET /api/mods
    if (tail.length === 0) {
      if (method !== 'GET') {
        sendJsonError(res, 405, 'METHOD_NOT_ALLOWED', 'Method Not Allowed');
        return true;
      }
      const canManageMods = isLoopback && Boolean(user);
      sendJson(res, 200, {
        mods: ctx.modManager.listMods(),
        modsDir: canManageMods ? ctx.modManager.getModsDir() : null,
        canManageMods,
      });
      return true;
    }

    // GET /api/mods/:gameId/client/:entryName
    if (tail.length === 3 && tail[1] === 'client') {
      if (method !== 'GET') {
        sendJsonError(res, 405, 'METHOD_NOT_ALLOWED', 'Method Not Allowed');
        return true;
      }
      const gameId = tail[0] ?? '';
      const entryName = tail[2] ?? '';
      assertValidModGameId(gameId);
      const entryKey = Object.hasOwn(CLIENT_ENTRY_ROUTE_MAP, entryName)
        ? CLIENT_ENTRY_ROUTE_MAP[entryName]
        : undefined;
      if (!entryKey) {
        return sendModError(404, 'MOD_ENTRY_NOT_FOUND', `Client entry "${entryName}" not found`, gameId);
      }

      const file = await ctx.modManager.readClientEntryFile(gameId, entryKey);
      if (!file) {
        return sendModError(404, 'MOD_ENTRY_NOT_FOUND', `Mod entry "${entryName}" not found`, gameId);
      }

      const versionParam = searchParams.get('v')?.trim() ?? '';
      const cacheControl =
        versionParam && versionParam === file.archiveSha256
          ? 'public, max-age=31536000, immutable'
          : 'no-store';

      res.writeHead(200, {
        'Content-Type': file.contentType,
        'Content-Length': file.bytes.byteLength,
        'Cache-Control': cacheControl,
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(file.bytes);
      return true;
    }

    // All remaining /api/mods/* endpoints are write/management operations: strictly loopback + auth + CSRF!
    if (!isLoopback) {
      return sendModError(
        403,
        'LOOPBACK_ONLY',
        'Mod management endpoints only accept loopback connections',
      );
    }
    if (!user) {
      return sendModError(401, 'UNAUTHORIZED', 'Authentication required to manage mods');
    }
    if (
      (method === 'POST' || method === 'PUT' || method === 'DELETE' || method === 'PATCH') &&
      !isSameOriginRequest(req)
    ) {
      return sendModError(403, 'FORBIDDEN_ORIGIN', 'Cross-origin mod write request rejected');
    }

    // POST /api/mods/import
    if (tail.length === 1 && tail[0] === 'import') {
      if (method !== 'POST') {
        sendJsonError(res, 405, 'METHOD_NOT_ALLOWED', 'Method Not Allowed');
        return true;
      }
      const rawBytes = await readRawBody(req, DEFAULT_MAX_TGM_ARCHIVE_BYTES);
      const { summary, upgraded } = await ctx.modManager.importModBytes(rawBytes);
      logModsEvent(ctx.logger, {
        event: 'mods.import',
        requestId,
        gameId: summary.gameId,
        message: `${upgraded ? 'Upgraded' : 'Imported'} mod ${summary.gameId}@${summary.version}`,
        meta: {
          userId: user.id,
          version: summary.version,
          profile: summary.profile,
          upgraded,
        },
      });
      sendJson(res, 200, { mod: summary, upgraded });
      return true;
    }

    // POST /api/mods/rescan
    if (tail.length === 1 && tail[0] === 'rescan') {
      if (method !== 'POST') {
        sendJsonError(res, 405, 'METHOD_NOT_ALLOWED', 'Method Not Allowed');
        return true;
      }
      const mods = await ctx.modManager.scanModsDir();
      logModsEvent(ctx.logger, {
        event: 'mods.rescan',
        requestId,
        message: `Rescanned mods directory (${mods.length} active mods)`,
        meta: { userId: user.id, modCount: mods.length },
      });
      sendJson(res, 200, {
        mods,
        modsDir: ctx.modManager.getModsDir(),
      });
      return true;
    }

    // DELETE /api/mods/:gameId
    if (tail.length === 1) {
      if (method !== 'DELETE') {
        sendJsonError(res, 405, 'METHOD_NOT_ALLOWED', 'Method Not Allowed');
        return true;
      }
      const gameId = tail[0] ?? '';
      assertValidModGameId(gameId);
      await ctx.modManager.deleteMod(gameId);
      logModsEvent(ctx.logger, {
        event: 'mods.delete',
        requestId,
        gameId,
        message: `Uninstalled mod ${gameId}`,
        meta: { userId: user.id },
      });
      sendJson(res, 200, { ok: true, gameId });
      return true;
    }

    return sendModError(404, 'NOT_FOUND', 'Mod endpoint not found');
  } catch (err) {
    if (err instanceof ModsHttpError || err instanceof HttpBodyError) {
      return sendModError(err.status, err.code, err.message);
    }
    if (err instanceof TgmValidationError) {
      return sendModError(400, err.code, err.message);
    }
    const detail = err instanceof Error ? err.message : String(err);
    return sendModError(500, 'INTERNAL_ERROR', detail);
  }
}
