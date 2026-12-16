import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import {
  TgpValidationError,
  decodeAndVerifyTgpPack,
  type StoredPackSummary,
} from '@factory/asset-kit';
import type { AuthService } from './auth/auth-service.js';
import {
  HttpBodyError,
  MAX_TGP_BODY_BYTES,
  extractSessionToken,
  isLoopbackAddress,
  isSameOriginRequest,
  readJsonBody,
  readRawBody,
  sendJson,
  sendJsonError,
} from './http-helpers.js';
import {
  LocalPacksHttpError,
  assertValidPathId,
  listVerifiedGamePacks,
  resolveGameDir,
  resolvePackTarget,
  resolveVerifiedBaseDir,
} from './local-pack-fs.js';

export interface LocalPacksRouteContext {
  authService: AuthService;
  resolveRemoteAddress: (req: IncomingMessage) => string | undefined;
}

function parseOptionalSchemaVersion(rawValue: string | null): number | undefined {
  if (rawValue === null || rawValue === '') return undefined;
  if (!/^\d+$/.test(rawValue)) {
    throw new LocalPacksHttpError(
      400,
      'INVALID_SCHEMA_VERSION',
      'schemaVersion must be a positive integer',
    );
  }
  const parsed = Number.parseInt(rawValue, 10);
  if (parsed <= 0) {
    throw new LocalPacksHttpError(
      400,
      'INVALID_SCHEMA_VERSION',
      'schemaVersion must be a positive integer',
    );
  }
  return parsed;
}

/**
 * Handles S2 loopback local-pack directory endpoints under /api/local-packs/*.
 */
export async function handleLocalPacksRoutes(
  segments: string[],
  searchParams: URLSearchParams,
  req: IncomingMessage,
  res: ServerResponse,
  ctx: LocalPacksRouteContext,
): Promise<boolean> {
  if (segments[0] !== 'api' || segments[1] !== 'local-packs') {
    return false;
  }

  const method = (req.method ?? 'GET').toUpperCase();

  try {
    // 1. Strict loopback check using socket remoteAddress only (never X-Forwarded-For).
    if (!isLoopbackAddress(ctx.resolveRemoteAddress(req))) {
      sendJsonError(
        res,
        403,
        'LOOPBACK_ONLY',
        'Local pack directory API only accepts loopback connections',
      );
      return true;
    }

    // 2. Session authentication check.
    const user = ctx.authService.getUserBySessionToken(extractSessionToken(req));
    if (!user) {
      sendJsonError(res, 401, 'UNAUTHORIZED', 'Authentication required');
      return true;
    }

    // 3. Same-Origin CSRF guard on write methods.
    if (
      (method === 'POST' || method === 'PUT' || method === 'DELETE' || method === 'PATCH') &&
      !isSameOriginRequest(req)
    ) {
      sendJsonError(res, 403, 'FORBIDDEN_ORIGIN', 'Cross-origin write request rejected');
      return true;
    }

    // 4. localPacksDir must be configured on the user account.
    if (!user.localPacksDir) {
      sendJsonError(res, 400, 'LOCAL_DIR_NOT_SET', 'Local packs directory is not configured');
      return true;
    }

    const tail = segments.slice(2);
    if (tail.length === 0) {
      sendJsonError(res, 404, 'NOT_FOUND', 'Missing gameId');
      return true;
    }
    if (tail.length > 2) {
      const hasTraversal = tail.some((seg) => seg === '.' || seg === '..' || seg.includes('..'));
      sendJsonError(
        res,
        hasTraversal ? 403 : 404,
        hasTraversal ? 'FORBIDDEN_PATH' : 'NOT_FOUND',
        hasTraversal ? 'Path traversal rejected' : 'Not Found',
      );
      return true;
    }

    const realBaseDir = await resolveVerifiedBaseDir(user.localPacksDir);
    const gameId = tail[0] ?? '';

    if (tail.length === 1) {
      if (method !== 'GET') {
        sendJsonError(res, 405, 'METHOD_NOT_ALLOWED', 'Method Not Allowed');
        return true;
      }
      const gameDirInfo = await resolveGameDir(realBaseDir, gameId, false);
      const storedActiveId = ctx.authService.getActivePackId(user.id, gameId);
      if (!gameDirInfo.exists) {
        sendJson(res, 200, {
          packs: [],
          activePackId: null,
          localPacksDir: user.localPacksDir,
        });
        return true;
      }
      const packs = await listVerifiedGamePacks(
        realBaseDir,
        gameDirInfo.realGameDir,
        gameId,
        storedActiveId,
      );
      const activePackId = packs.some((pack) => pack.packId === storedActiveId)
        ? storedActiveId
        : null;
      sendJson(res, 200, {
        packs,
        activePackId,
        localPacksDir: user.localPacksDir,
      });
      return true;
    }

    const second = tail[1] ?? '';

    if (second === 'active') {
      if (method === 'GET') {
        const activePackId = ctx.authService.getActivePackId(user.id, gameId);
        const gameDirInfo = await resolveGameDir(realBaseDir, gameId, false);
        if (!activePackId || !gameDirInfo.exists) {
          res.writeHead(204);
          res.end();
          return true;
        }
        const target = await resolvePackTarget(realBaseDir, gameDirInfo.realGameDir, activePackId);
        if (!target.exists) {
          res.writeHead(204);
          res.end();
          return true;
        }
        const bytes = new Uint8Array(await fs.readFile(target.targetPath));
        const verified = await decodeAndVerifyTgpPack(bytes, gameId);
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': bytes.byteLength,
          'Cache-Control': 'no-store',
          'X-Tgp-Pack-Id': verified.manifest.packId,
          'X-Tgp-Schema-Version': String(verified.manifest.schemaVersion),
        });
        res.end(bytes);
        return true;
      }

      if (method === 'PUT') {
        const body = await readJsonBody(req);
        if (
          typeof body !== 'object' ||
          body === null ||
          Array.isArray(body) ||
          !Object.hasOwn(body, 'packId')
        ) {
          sendJsonError(res, 400, 'INVALID_INPUT', 'Expected { packId: string | null }');
          return true;
        }
        const rawPackId = (body as Record<string, unknown>).packId;
        if (rawPackId === null) {
          await resolveGameDir(realBaseDir, gameId, false);
          ctx.authService.setActivePackId(user.id, gameId, null);
          sendJson(res, 200, { activePackId: null });
          return true;
        }
        if (typeof rawPackId !== 'string') {
          sendJsonError(res, 400, 'INVALID_INPUT', 'packId must be a string or null');
          return true;
        }
        const gameDirInfo = await resolveGameDir(realBaseDir, gameId, false);
        assertValidPathId(rawPackId, 'packId');
        if (!gameDirInfo.exists) {
          sendJsonError(
            res,
            404,
            'PACK_NOT_FOUND',
            `Pack "${rawPackId}" not found for game "${gameId}"`,
          );
          return true;
        }
        const target = await resolvePackTarget(realBaseDir, gameDirInfo.realGameDir, rawPackId);
        if (!target.exists) {
          sendJsonError(
            res,
            404,
            'PACK_NOT_FOUND',
            `Pack "${rawPackId}" not found for game "${gameId}"`,
          );
          return true;
        }
        ctx.authService.setActivePackId(user.id, gameId, rawPackId);
        sendJson(res, 200, { activePackId: rawPackId });
        return true;
      }

      sendJsonError(res, 405, 'METHOD_NOT_ALLOWED', 'Method Not Allowed');
      return true;
    }

    if (second === 'import') {
      if (method !== 'POST') {
        sendJsonError(res, 405, 'METHOD_NOT_ALLOWED', 'Method Not Allowed');
        return true;
      }
      assertValidPathId(gameId, 'gameId');
      const expectedSchemaVersion = parseOptionalSchemaVersion(searchParams.get('schemaVersion'));
      const activate = searchParams.get('activate') === 'true';

      const rawBytes = await readRawBody(req, MAX_TGP_BODY_BYTES);
      const verified = await decodeAndVerifyTgpPack(rawBytes, gameId, expectedSchemaVersion);
      assertValidPathId(verified.manifest.packId, 'packId');

      const gameDirInfo = await resolveGameDir(realBaseDir, gameId, true);
      const target = await resolvePackTarget(
        realBaseDir,
        gameDirInfo.realGameDir,
        verified.manifest.packId,
      );

      const tempPath = path.join(gameDirInfo.realGameDir, `.tmp-${crypto.randomUUID()}.tgp`);
      try {
        await fs.writeFile(tempPath, rawBytes);
        await fs.rename(tempPath, target.targetPath);
      } catch (err) {
        await fs.rm(tempPath, { force: true }).catch(() => {});
        throw err;
      }

      if (activate) {
        ctx.authService.setActivePackId(user.id, gameId, verified.manifest.packId);
      }
      const activePackId = ctx.authService.getActivePackId(user.id, gameId);
      const summary: StoredPackSummary = {
        packId: verified.manifest.packId,
        gameId: verified.manifest.gameId,
        schemaVersion: verified.manifest.schemaVersion,
        name: verified.manifest.name,
        version: verified.manifest.version,
        defaultRenderMode: verified.manifest.defaultRenderMode,
        slotCount: Object.keys(verified.manifest.slotMappings).length,
        importedAt: new Date().toISOString(),
        active: activePackId === verified.manifest.packId,
      };
      sendJson(res, 200, summary);
      return true;
    }

    if (method !== 'DELETE') {
      sendJsonError(res, 405, 'METHOD_NOT_ALLOWED', 'Method Not Allowed');
      return true;
    }

    assertValidPathId(second, 'packId');
    const gameDirInfo = await resolveGameDir(realBaseDir, gameId, false);
    if (gameDirInfo.exists) {
      const target = await resolvePackTarget(realBaseDir, gameDirInfo.realGameDir, second);
      if (target.exists) {
        await fs.rm(target.targetPath, { force: true });
      }
    }
    if (ctx.authService.getActivePackId(user.id, gameId) === second) {
      ctx.authService.setActivePackId(user.id, gameId, null);
    }
    sendJson(res, 200, {
      ok: true,
      activePackId: ctx.authService.getActivePackId(user.id, gameId),
    });
    return true;
  } catch (err) {
    if (err instanceof LocalPacksHttpError || err instanceof HttpBodyError) {
      sendJsonError(res, err.status, err.code, err.message);
      return true;
    }
    if (err instanceof TgpValidationError) {
      sendJsonError(res, 400, err.code, err.message);
      return true;
    }
    const detail = err instanceof Error ? err.message : String(err);
    sendJsonError(res, 500, 'INTERNAL_ERROR', detail);
    return true;
  }
}
