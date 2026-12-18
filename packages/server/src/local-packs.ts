import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import {
  TgpValidationError,
  decodeAndVerifyTgpPack,
  isValidSlotId,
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
import {
  getVerifiedPackMetadata,
  readVerifiedPackSlotAsset,
  removePackIndexAndSlots,
  toStoredPackMetadata,
  upsertPackIndexAndSlots,
} from './local-pack-index.js';
import type { JsonlLogger } from './logging/jsonl-logger.js';
import { logLocalPacksEvent } from './logging/server-log-helpers.js';

export interface LocalPacksRouteContext {
  authService: AuthService;
  resolveRemoteAddress: (req: IncomingMessage) => string | undefined;
  logger?: JsonlLogger;
  requestId?: string;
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
  const requestId = ctx.requestId ?? '';
  let resolvedGameId: string | undefined;

  const sendPackError = (
    status: number,
    code: string,
    message: string,
    gameIdForLog?: string,
  ): true => {
    logLocalPacksEvent(ctx.logger, {
      event: 'local_packs.error',
      requestId,
      level: status >= 500 ? 'error' : 'warn',
      gameId: gameIdForLog ?? resolvedGameId,
      errorCode: code,
      message,
    });
    sendJsonError(res, status, code, message);
    return true;
  };

  try {
    // 1. Strict loopback check using socket remoteAddress only (never X-Forwarded-For).
    if (!isLoopbackAddress(ctx.resolveRemoteAddress(req))) {
      return sendPackError(
        403,
        'LOOPBACK_ONLY',
        'Local pack directory API only accepts loopback connections',
      );
    }

    // 2. Session authentication check.
    const user = ctx.authService.getUserBySessionToken(extractSessionToken(req));
    if (!user) {
      return sendPackError(401, 'UNAUTHORIZED', 'Authentication required');
    }

    // 3. Same-Origin CSRF guard on write methods.
    if (
      (method === 'POST' || method === 'PUT' || method === 'DELETE' || method === 'PATCH') &&
      !isSameOriginRequest(req)
    ) {
      return sendPackError(403, 'FORBIDDEN_ORIGIN', 'Cross-origin write request rejected');
    }

    // 4. localPacksDir must be configured on the user account.
    if (!user.localPacksDir) {
      return sendPackError(400, 'LOCAL_DIR_NOT_SET', 'Local packs directory is not configured');
    }

    const tail = segments.slice(2);
    if (tail.length === 0) {
      return sendPackError(404, 'NOT_FOUND', 'Missing gameId');
    }
    if (tail.some((seg) => seg === '.' || seg === '..' || seg.includes('..'))) {
      return sendPackError(403, 'FORBIDDEN_PATH', 'Path traversal rejected');
    }
    if (tail.length > 4) {
      return sendPackError(404, 'NOT_FOUND', 'Not Found');
    }

    const realBaseDir = await resolveVerifiedBaseDir(user.localPacksDir);
    const gameId = tail[0] ?? '';
    resolvedGameId = gameId;

    // GET /api/local-packs/:gameId/active/meta — lightweight metadata only (zero binary transfer)
    if (tail.length === 3) {
      if (tail[1] !== 'active' || tail[2] !== 'meta') {
        return sendPackError(404, 'NOT_FOUND', 'Not Found');
      }
      if (method !== 'GET') {
        sendJsonError(res, 405, 'METHOD_NOT_ALLOWED', 'Method Not Allowed');
        return true;
      }
      const activePackId = ctx.authService.getActivePackId(user.id, gameId);
      const gameDirInfo = await resolveGameDir(realBaseDir, gameId, false);
      if (!activePackId || !gameDirInfo.exists) {
        res.writeHead(204);
        res.end();
        return true;
      }
      const metaInfo = await getVerifiedPackMetadata(
        realBaseDir,
        gameDirInfo.realGameDir,
        gameId,
        activePackId,
      );
      if (!metaInfo) {
        res.writeHead(204);
        res.end();
        return true;
      }
      sendJson(res, 200, toStoredPackMetadata(metaInfo.entry));
      return true;
    }

    // GET /api/local-packs/:gameId/:packId/slots/:slotId — on-demand single-slot binary read
    if (tail.length === 4) {
      if (tail[2] !== 'slots') {
        return sendPackError(404, 'NOT_FOUND', 'Not Found');
      }
      if (method !== 'GET') {
        sendJsonError(res, 405, 'METHOD_NOT_ALLOWED', 'Method Not Allowed');
        return true;
      }
      const packId = tail[1] ?? '';
      const slotId = tail[3] ?? '';
      assertValidPathId(packId, 'packId');
      if (!isValidSlotId(slotId)) {
        throw new LocalPacksHttpError(400, 'INVALID_SLOT_ID', `Invalid slotId "${slotId}"`);
      }
      const gameDirInfo = await resolveGameDir(realBaseDir, gameId, false);
      if (!gameDirInfo.exists) {
        return sendPackError(404, 'SLOT_NOT_FOUND', `Slot "${slotId}" not found`);
      }
      const slotAsset = await readVerifiedPackSlotAsset(
        realBaseDir,
        gameDirInfo.realGameDir,
        gameId,
        packId,
        slotId,
      );
      if (!slotAsset) {
        return sendPackError(404, 'SLOT_NOT_FOUND', `Slot "${slotId}" not found`);
      }
      res.writeHead(200, {
        'Content-Type': slotAsset.mimeType,
        'Content-Length': slotAsset.bytes.byteLength,
        'Cache-Control': 'no-store',
        'X-Tgp-Slot-Path': slotAsset.path,
        'X-Tgp-Slot-Sha256': slotAsset.sha256,
      });
      res.end(slotAsset.bytes);
      return true;
    }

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
          logLocalPacksEvent(ctx.logger, {
            event: 'local_packs.activate',
            requestId,
            gameId,
            message: `Deactivated local pack for ${gameId}`,
            meta: { userId: user.id, packId: null },
          });
          sendJson(res, 200, { activePackId: null });
          return true;
        }
        if (typeof rawPackId !== 'string') {
          return sendPackError(400, 'INVALID_INPUT', 'packId must be a string or null');
        }
        const gameDirInfo = await resolveGameDir(realBaseDir, gameId, false);
        assertValidPathId(rawPackId, 'packId');
        if (!gameDirInfo.exists) {
          return sendPackError(
            404,
            'PACK_NOT_FOUND',
            `Pack "${rawPackId}" not found for game "${gameId}"`,
          );
        }
        const target = await resolvePackTarget(realBaseDir, gameDirInfo.realGameDir, rawPackId);
        if (!target.exists) {
          return sendPackError(
            404,
            'PACK_NOT_FOUND',
            `Pack "${rawPackId}" not found for game "${gameId}"`,
          );
        }
        ctx.authService.setActivePackId(user.id, gameId, rawPackId);
        logLocalPacksEvent(ctx.logger, {
          event: 'local_packs.activate',
          requestId,
          gameId,
          message: `Activated local pack ${rawPackId} for ${gameId}`,
          meta: { userId: user.id, packId: rawPackId },
        });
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

      let importedAt: string;
      try {
        const indexedEntry = await upsertPackIndexAndSlots(
          realBaseDir,
          gameDirInfo.realGameDir,
          target.targetPath,
          verified,
        );
        importedAt = indexedEntry.summary.importedAt;
      } catch (indexErr) {
        if (indexErr instanceof LocalPacksHttpError) {
          throw indexErr;
        }
        const detail = indexErr instanceof Error ? indexErr.message : String(indexErr);
        logLocalPacksEvent(ctx.logger, {
          event: 'local_packs.error',
          requestId,
          level: 'warn',
          gameId,
          errorCode: 'INDEX_CACHE_WARN',
          message: `Failed to update S2 index/slot cache for ${verified.manifest.packId}: ${detail}`,
          meta: { userId: user.id, packId: verified.manifest.packId },
        });
        importedAt = (await fs.stat(target.targetPath)).mtime.toISOString();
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
        importedAt,
        active: activePackId === verified.manifest.packId,
      };
      logLocalPacksEvent(ctx.logger, {
        event: 'local_packs.import',
        requestId,
        gameId,
        message: `Imported local pack ${summary.packId} for ${gameId}`,
        meta: {
          userId: user.id,
          packId: summary.packId,
          schemaVersion: summary.schemaVersion,
          activate,
        },
      });
      sendJson(res, 200, summary);
      return true;
    }

    if (method !== 'DELETE') {
      return sendPackError(405, 'METHOD_NOT_ALLOWED', 'Method Not Allowed');
    }

    assertValidPathId(second, 'packId');
    const gameDirInfo = await resolveGameDir(realBaseDir, gameId, false);
    if (gameDirInfo.exists) {
      const target = await resolvePackTarget(realBaseDir, gameDirInfo.realGameDir, second);
      if (target.exists) {
        await fs.rm(target.targetPath, { force: true });
      }
      await removePackIndexAndSlots(realBaseDir, gameDirInfo.realGameDir, second);
    }
    if (ctx.authService.getActivePackId(user.id, gameId) === second) {
      ctx.authService.setActivePackId(user.id, gameId, null);
    }
    logLocalPacksEvent(ctx.logger, {
      event: 'local_packs.delete',
      requestId,
      gameId,
      message: `Deleted local pack ${second} for ${gameId}`,
      meta: { userId: user.id, packId: second },
    });
    sendJson(res, 200, {
      ok: true,
      activePackId: ctx.authService.getActivePackId(user.id, gameId),
    });
    return true;
  } catch (err) {
    if (err instanceof LocalPacksHttpError || err instanceof HttpBodyError) {
      return sendPackError(err.status, err.code, err.message);
    }
    if (err instanceof TgpValidationError) {
      return sendPackError(400, err.code, err.message);
    }
    const detail = err instanceof Error ? err.message : String(err);
    return sendPackError(500, 'INTERNAL_ERROR', detail);
  }
}
