import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  TgpManifestSchema,
  TgpValidationError,
  decodeAndVerifyTgpPack,
  getMimeTypeFromPath,
  isValidSlotId,
  type StoredPackMetadata,
  type StoredPackSummary,
  type TgpManifest,
  type TgpPackData,
} from '@factory/asset-kit';
import {
  LocalPacksHttpError,
  SLOTS_CACHE_DIRNAME,
  assertValidPathId,
  isInsideStrictSubtree,
  isReservedPackId,
  resolvePackTarget,
} from './local-pack-fs.js';
import {
  readSlotFromDiskCache,
  rebuildAndReadSlotLocked,
  removePackSlotsDirOnly,
  withPathLock,
  writeSlotsCacheDirLocked,
  type VerifiedDiskSlotAsset,
} from './local-pack-slots.js';

export { SLOTS_CACHE_DIRNAME, removePackSlotsDirOnly, withPathLock, type VerifiedDiskSlotAsset };
export const PACKS_INDEX_FILENAME = '.packs-index.json';
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const PROCESS_INDEX_HMAC_KEY = crypto.randomBytes(32);

export interface PackIndexEntry {
  packId: string;
  gameId: string;
  mtimeMs: number;
  size: number;
  summary: Omit<StoredPackSummary, 'active'>;
  manifest: TgpManifest;
  strings: Record<string, string>;
}

export interface GamePacksIndexFile {
  schemaVersion: 1;
  entries: Record<string, PackIndexEntry>;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function computeIndexHmac(entries: Record<string, unknown>): string {
  return crypto
    .createHmac('sha256', PROCESS_INDEX_HMAC_KEY)
    .update(JSON.stringify({ schemaVersion: 1, entries }))
    .digest('hex');
}

function validateIndexEntry(key: string, raw: unknown): PackIndexEntry | null {
  if (!isValidSlotId(key) || isReservedPackId(key) || !isPlainRecord(raw)) return null;
  if (raw.packId !== key || typeof raw.gameId !== 'string' || !isValidSlotId(raw.gameId)) {
    return null;
  }
  if (
    typeof raw.mtimeMs !== 'number' ||
    !Number.isFinite(raw.mtimeMs) ||
    typeof raw.size !== 'number' ||
    !Number.isInteger(raw.size) ||
    raw.size < 0
  ) {
    return null;
  }
  const parsedManifest = TgpManifestSchema.safeParse(raw.manifest);
  if (!parsedManifest.success) return null;
  const manifest = parsedManifest.data;
  if (manifest.packId !== key || manifest.gameId !== raw.gameId) return null;

  if (!isPlainRecord(raw.strings)) return null;
  const strings: Record<string, string> = {};
  for (const [strKey, strVal] of Object.entries(raw.strings)) {
    if (typeof strVal !== 'string') return null;
    strings[strKey] = strVal;
  }

  if (!isPlainRecord(raw.summary)) return null;
  const summary = raw.summary;
  if (
    summary.packId !== key ||
    summary.gameId !== raw.gameId ||
    summary.schemaVersion !== manifest.schemaVersion ||
    summary.name !== manifest.name ||
    summary.version !== manifest.version ||
    summary.defaultRenderMode !== manifest.defaultRenderMode ||
    summary.slotCount !== Object.keys(manifest.slotMappings).length ||
    typeof summary.importedAt !== 'string'
  ) {
    return null;
  }

  return {
    packId: key,
    gameId: raw.gameId,
    mtimeMs: raw.mtimeMs,
    size: raw.size,
    summary: {
      packId: key,
      gameId: raw.gameId,
      schemaVersion: manifest.schemaVersion,
      name: manifest.name,
      version: manifest.version,
      defaultRenderMode: manifest.defaultRenderMode,
      slotCount: Object.keys(manifest.slotMappings).length,
      importedAt: summary.importedAt,
    },
    manifest,
    strings,
  };
}

export function buildIndexEntry(
  verified: TgpPackData,
  mtimeMs: number,
  size: number,
  importedAt: string,
): PackIndexEntry {
  return {
    packId: verified.manifest.packId,
    gameId: verified.manifest.gameId,
    mtimeMs,
    size,
    summary: {
      packId: verified.manifest.packId,
      gameId: verified.manifest.gameId,
      schemaVersion: verified.manifest.schemaVersion,
      name: verified.manifest.name,
      version: verified.manifest.version,
      defaultRenderMode: verified.manifest.defaultRenderMode,
      slotCount: Object.keys(verified.manifest.slotMappings).length,
      importedAt,
    },
    manifest: verified.manifest,
    strings: verified.strings,
  };
}

export async function readPacksIndex(
  realBaseDir: string,
  realGameDir: string,
): Promise<GamePacksIndexFile> {
  const indexPath = path.join(realGameDir, PACKS_INDEX_FILENAME);
  if (!isInsideStrictSubtree(realBaseDir, indexPath) || !isInsideStrictSubtree(realGameDir, indexPath)) {
    return { schemaVersion: 1, entries: {} };
  }
  try {
    const lst = await fs.lstat(indexPath);
    if (lst.isSymbolicLink() || !lst.isFile()) {
      return { schemaVersion: 1, entries: {} };
    }
    const realIndex = await fs.realpath(indexPath);
    if (!isInsideStrictSubtree(realBaseDir, realIndex) || !isInsideStrictSubtree(realGameDir, realIndex)) {
      return { schemaVersion: 1, entries: {} };
    }
    const parsed = JSON.parse(await fs.readFile(realIndex, 'utf8')) as unknown;
    if (!isPlainRecord(parsed) || parsed.schemaVersion !== 1 || !isPlainRecord(parsed.entries)) {
      return { schemaVersion: 1, entries: {} };
    }
    if (typeof parsed.hmac !== 'string' || !SHA256_HEX_RE.test(parsed.hmac)) {
      return { schemaVersion: 1, entries: {} };
    }
    const expectedHmac = computeIndexHmac(parsed.entries);
    if (
      !crypto.timingSafeEqual(
        Buffer.from(parsed.hmac, 'hex'),
        Buffer.from(expectedHmac, 'hex'),
      )
    ) {
      return { schemaVersion: 1, entries: {} };
    }
    const validatedEntries: Record<string, PackIndexEntry> = {};
    for (const [key, value] of Object.entries(parsed.entries)) {
      const validated = validateIndexEntry(key, value);
      if (!validated) {
        return { schemaVersion: 1, entries: {} };
      }
      validatedEntries[key] = validated;
    }
    return { schemaVersion: 1, entries: validatedEntries };
  } catch {
    // Missing, tampered, or malformed cache index is safely rebuilt on demand.
  }
  return { schemaVersion: 1, entries: {} };
}

export async function writePacksIndex(
  realBaseDir: string,
  realGameDir: string,
  index: GamePacksIndexFile,
): Promise<void> {
  const indexPath = path.join(realGameDir, PACKS_INDEX_FILENAME);
  if (!isInsideStrictSubtree(realBaseDir, indexPath) || !isInsideStrictSubtree(realGameDir, indexPath)) {
    throw new LocalPacksHttpError(403, 'FORBIDDEN_PATH', 'Index file escapes localPacksDir');
  }
  const signedPayload = {
    schemaVersion: 1 as const,
    hmac: computeIndexHmac(index.entries),
    entries: index.entries,
  };
  const tmpPath = path.join(realGameDir, `.tmp-index-${crypto.randomUUID()}.json`);
  try {
    await fs.writeFile(tmpPath, `${JSON.stringify(signedPayload, null, 2)}\n`, 'utf8');
    await fs.rename(tmpPath, indexPath);
  } catch (err) {
    await fs.rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  }
}

export async function upsertPackIndexAndSlots(
  realBaseDir: string,
  realGameDir: string,
  packTargetPath: string,
  verified: TgpPackData,
): Promise<PackIndexEntry> {
  const packId = verified.manifest.packId;
  assertValidPathId(packId, 'packId');
  const stat = await fs.stat(packTargetPath);
  const entry = buildIndexEntry(verified, stat.mtimeMs, stat.size, stat.mtime.toISOString());

  await withPathLock(`slots:${realGameDir}:${packId}`, () =>
    writeSlotsCacheDirLocked(realBaseDir, realGameDir, packId, verified, stat.mtimeMs, stat.size),
  );

  await withPathLock(`index:${realGameDir}`, async () => {
    const index = await readPacksIndex(realBaseDir, realGameDir);
    index.entries[packId] = entry;
    await writePacksIndex(realBaseDir, realGameDir, index);
  });
  return entry;
}

export async function removePackIndexAndSlots(
  realBaseDir: string,
  realGameDir: string,
  packId: string,
): Promise<void> {
  assertValidPathId(packId, 'packId');
  await removePackSlotsDirOnly(realBaseDir, realGameDir, packId).catch((err) => {
    if (err instanceof LocalPacksHttpError) throw err;
  });

  await withPathLock(`index:${realGameDir}`, async () => {
    const index = await readPacksIndex(realBaseDir, realGameDir);
    if (Object.hasOwn(index.entries, packId)) {
      delete index.entries[packId];
      await writePacksIndex(realBaseDir, realGameDir, index).catch(() => {});
    }
  });
}

export async function getVerifiedPackMetadata(
  realBaseDir: string,
  realGameDir: string,
  gameId: string,
  packId: string,
): Promise<{ entry: PackIndexEntry; targetPath: string } | null> {
  const target = await resolvePackTarget(realBaseDir, realGameDir, packId);
  if (!target.exists) return null;

  const stat = await fs.stat(target.targetPath);
  const index = await readPacksIndex(realBaseDir, realGameDir);
  const cached = Object.hasOwn(index.entries, packId) ? index.entries[packId] : undefined;
  if (
    cached &&
    cached.gameId === gameId &&
    cached.packId === packId &&
    cached.mtimeMs === stat.mtimeMs &&
    cached.size === stat.size
  ) {
    return { entry: cached, targetPath: target.targetPath };
  }

  const bytes = new Uint8Array(await fs.readFile(target.targetPath));
  const verified = await decodeAndVerifyTgpPack(bytes, gameId);
  if (verified.manifest.packId !== packId) {
    return null;
  }
  const entry = await upsertPackIndexAndSlots(realBaseDir, realGameDir, target.targetPath, verified);
  return { entry, targetPath: target.targetPath };
}

export function toStoredPackMetadata(entry: PackIndexEntry): StoredPackMetadata {
  return {
    packId: entry.packId,
    gameId: entry.gameId,
    schemaVersion: entry.summary.schemaVersion,
    manifest: entry.manifest,
    strings: entry.strings,
  };
}

export async function readVerifiedPackSlotAsset(
  realBaseDir: string,
  realGameDir: string,
  gameId: string,
  packId: string,
  slotId: string,
): Promise<VerifiedDiskSlotAsset | null> {
  assertValidPathId(packId, 'packId');
  if (!isValidSlotId(slotId)) {
    throw new LocalPacksHttpError(400, 'INVALID_SLOT_ID', `Invalid slotId "${slotId}"`);
  }

  const metaInfo = await getVerifiedPackMetadata(realBaseDir, realGameDir, gameId, packId);
  if (!metaInfo) return null;

  const { entry, targetPath } = metaInfo;
  const mapping = Object.hasOwn(entry.manifest.slotMappings, slotId)
    ? entry.manifest.slotMappings[slotId]
    : undefined;
  if (!mapping) return null;

  const mimeType = getMimeTypeFromPath(mapping.path);
  if (!mimeType) {
    throw new TgpValidationError(
      'MANIFEST_INVALID',
      `Unsupported slot MIME path "${mapping.path}" for slot "${slotId}"`,
    );
  }

  const expectedSha = mapping.sha256.toLowerCase();
  const cachedBytes = await readSlotFromDiskCache(
    realBaseDir,
    realGameDir,
    packId,
    slotId,
    mapping.path,
    expectedSha,
    entry.mtimeMs,
    entry.size,
  );
  if (cachedBytes) {
    return { slotId, path: mapping.path, mimeType, sha256: expectedSha, bytes: cachedBytes };
  }

  const rebuilt = await rebuildAndReadSlotLocked({
    realBaseDir,
    realGameDir,
    targetPath,
    gameId,
    packId,
    slotId,
    mappingPath: mapping.path,
    mimeType,
    expectedSha256: expectedSha,
    expectedMtimeMs: entry.mtimeMs,
    expectedSize: entry.size,
  });
  if (!rebuilt) return null;

  if (rebuilt.refreshedPack) {
    const refreshed = buildIndexEntry(
      rebuilt.refreshedPack.verified,
      rebuilt.refreshedPack.mtimeMs,
      rebuilt.refreshedPack.size,
      rebuilt.refreshedPack.importedAt,
    );
    await withPathLock(`index:${realGameDir}`, async () => {
      const idx = await readPacksIndex(realBaseDir, realGameDir);
      idx.entries[packId] = refreshed;
      await writePacksIndex(realBaseDir, realGameDir, idx);
    }).catch(() => {});
  }
  return rebuilt.asset;
}
