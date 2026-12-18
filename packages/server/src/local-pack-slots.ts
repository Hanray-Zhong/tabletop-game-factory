import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  computeSha256Hex,
  decodeAndVerifyTgpPack,
  isValidSlotId,
  type TgpAssetMimeType,
  type TgpPackData,
} from '@factory/asset-kit';
import {
  assertSafePackSlotsPath,
  assertValidPathId,
  isInsideStrictSubtree,
  resolveSafeSlotsRoot,
} from './local-pack-fs.js';

const SLOT_CACHE_META_FILENAME = '.cache-meta.json';
const activePathLocks = new Map<string, Promise<void>>();

export interface VerifiedDiskSlotAsset {
  slotId: string;
  path: string;
  mimeType: TgpAssetMimeType;
  sha256: string;
  bytes: Uint8Array;
}

export async function withPathLock<T>(lockKey: string, task: () => Promise<T>): Promise<T> {
  const prev = activePathLocks.get(lockKey) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const queued = prev.then(() => current);
  activePathLocks.set(lockKey, queued);
  await prev;
  try {
    return await task();
  } finally {
    release();
    if (activePathLocks.get(lockKey) === queued) {
      activePathLocks.delete(lockKey);
    }
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function slotCacheFileName(slotId: string, archivePath: string): string {
  const dotIdx = archivePath.lastIndexOf('.');
  const rawExt = dotIdx >= 0 ? archivePath.slice(dotIdx + 1).toLowerCase() : 'bin';
  const safeExt = /^[a-z0-9]{1,8}$/.test(rawExt) ? rawExt : 'bin';
  return `${slotId}.${safeExt}`;
}

export async function writeSlotsCacheDirLocked(
  realBaseDir: string,
  realGameDir: string,
  packId: string,
  verified: TgpPackData,
  mtimeMs: number,
  size: number,
): Promise<void> {
  const { realSlotsRoot } = await resolveSafeSlotsRoot(realBaseDir, realGameDir, true);
  const finalInfo = await assertSafePackSlotsPath(realBaseDir, realGameDir, realSlotsRoot, packId);
  const stageDir = path.join(realSlotsRoot, `.tmp-${packId}-${crypto.randomUUID()}`);

  try {
    await fs.mkdir(stageDir);
    for (const [slotId, asset] of Object.entries(verified.images)) {
      if (!isValidSlotId(slotId)) continue;
      const targetFile = path.join(stageDir, slotCacheFileName(slotId, asset.path));
      await fs.writeFile(targetFile, asset.bytes);
    }
    await fs.writeFile(
      path.join(stageDir, SLOT_CACHE_META_FILENAME),
      JSON.stringify({ mtimeMs, size }),
      'utf8',
    );
    if (finalInfo.exists) {
      await fs.rm(finalInfo.dirPath, { recursive: true, force: true });
    }
    await fs.rename(stageDir, path.join(realSlotsRoot, packId));
  } catch (err) {
    await fs.rm(stageDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}

export async function removePackSlotsDirOnly(
  realBaseDir: string,
  realGameDir: string,
  packId: string,
): Promise<void> {
  assertValidPathId(packId, 'packId');
  await withPathLock(`slots:${realGameDir}:${packId}`, async () => {
    const slotsRoot = await resolveSafeSlotsRoot(realBaseDir, realGameDir, false);
    if (!slotsRoot.exists) return;
    const packDir = await assertSafePackSlotsPath(
      realBaseDir,
      realGameDir,
      slotsRoot.realSlotsRoot,
      packId,
    );
    if (packDir.exists) {
      await fs.rm(packDir.dirPath, { recursive: true, force: true });
    }
  });
}

export async function readSlotFromDiskCache(
  realBaseDir: string,
  realGameDir: string,
  packId: string,
  slotId: string,
  mappingPath: string,
  expectedSha256: string,
  expectedMtimeMs: number,
  expectedSize: number,
): Promise<Uint8Array | null> {
  const slotsRoot = await resolveSafeSlotsRoot(realBaseDir, realGameDir, false);
  if (!slotsRoot.exists) return null;
  const packDir = await assertSafePackSlotsPath(
    realBaseDir,
    realGameDir,
    slotsRoot.realSlotsRoot,
    packId,
  );
  if (!packDir.exists) return null;

  const metaPath = path.join(packDir.dirPath, SLOT_CACHE_META_FILENAME);
  const slotPath = path.join(packDir.dirPath, slotCacheFileName(slotId, mappingPath));
  try {
    const metaLst = await fs.lstat(metaPath);
    if (metaLst.isSymbolicLink() || !metaLst.isFile()) return null;
    const realMeta = await fs.realpath(metaPath);
    if (!isInsideStrictSubtree(packDir.dirPath, realMeta)) return null;
    const parsedMeta = JSON.parse(await fs.readFile(realMeta, 'utf8')) as unknown;
    if (
      !isPlainRecord(parsedMeta) ||
      parsedMeta.mtimeMs !== expectedMtimeMs ||
      parsedMeta.size !== expectedSize
    ) {
      return null;
    }

    const slotLst = await fs.lstat(slotPath);
    if (slotLst.isSymbolicLink() || !slotLst.isFile()) return null;
    const realSlotFile = await fs.realpath(slotPath);
    if (
      !isInsideStrictSubtree(realBaseDir, realSlotFile) ||
      !isInsideStrictSubtree(packDir.dirPath, realSlotFile)
    ) {
      return null;
    }
    const candidateBytes = new Uint8Array(await fs.readFile(realSlotFile));
    const actualSha = await computeSha256Hex(candidateBytes);
    return actualSha === expectedSha256 ? candidateBytes : null;
  } catch {
    return null;
  }
}

export async function rebuildAndReadSlotLocked(params: {
  realBaseDir: string;
  realGameDir: string;
  targetPath: string;
  gameId: string;
  packId: string;
  slotId: string;
  mappingPath: string;
  mimeType: TgpAssetMimeType;
  expectedSha256: string;
  expectedMtimeMs: number;
  expectedSize: number;
}): Promise<{
  asset: VerifiedDiskSlotAsset;
  refreshedPack: { verified: TgpPackData; mtimeMs: number; size: number; importedAt: string } | null;
} | null> {
  return withPathLock(`slots:${params.realGameDir}:${params.packId}`, async () => {
    const retryBytes = await readSlotFromDiskCache(
      params.realBaseDir,
      params.realGameDir,
      params.packId,
      params.slotId,
      params.mappingPath,
      params.expectedSha256,
      params.expectedMtimeMs,
      params.expectedSize,
    );
    if (retryBytes) {
      return {
        asset: {
          slotId: params.slotId,
          path: params.mappingPath,
          mimeType: params.mimeType,
          sha256: params.expectedSha256,
          bytes: retryBytes,
        },
        refreshedPack: null,
      };
    }

    const freshStat = await fs.stat(params.targetPath);
    const rawPack = new Uint8Array(await fs.readFile(params.targetPath));
    const verified = await decodeAndVerifyTgpPack(rawPack, params.gameId);
    if (verified.manifest.packId !== params.packId) {
      return null;
    }
    await writeSlotsCacheDirLocked(
      params.realBaseDir,
      params.realGameDir,
      params.packId,
      verified,
      freshStat.mtimeMs,
      freshStat.size,
    );
    const extracted = Object.hasOwn(verified.images, params.slotId)
      ? verified.images[params.slotId]
      : undefined;
    if (!extracted) return null;

    const refreshedPack =
      freshStat.mtimeMs !== params.expectedMtimeMs || freshStat.size !== params.expectedSize
        ? {
            verified,
            mtimeMs: freshStat.mtimeMs,
            size: freshStat.size,
            importedAt: freshStat.mtime.toISOString(),
          }
        : null;
    return {
      asset: {
        slotId: params.slotId,
        path: extracted.path,
        mimeType: extracted.mimeType,
        sha256: extracted.sha256.toLowerCase(),
        bytes: extracted.bytes,
      },
      refreshedPack,
    };
  });
}
