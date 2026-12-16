import fs from 'node:fs/promises';
import path from 'node:path';
import {
  decodeAndVerifyTgpPack,
  isValidSlotId,
  type StoredPackSummary,
} from '@factory/asset-kit';

export class LocalPacksHttpError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'LocalPacksHttpError';
    this.status = status;
    this.code = code;
  }
}

export function isInsideStrictSubtree(rootDir: string, targetPath: string): boolean {
  const rel = path.relative(rootDir, targetPath);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

const RESERVED_PACK_IDS = new Set(['active', 'import']);

export function assertValidPathId(value: string, kind: 'gameId' | 'packId'): void {
  if (
    value === '.' ||
    value.includes('..') ||
    value.includes('/') ||
    value.includes('\\') ||
    value.includes('\0')
  ) {
    throw new LocalPacksHttpError(403, 'FORBIDDEN_PATH', `Invalid ${kind} path segment`);
  }
  if (!isValidSlotId(value)) {
    throw new LocalPacksHttpError(
      400,
      kind === 'gameId' ? 'INVALID_GAME_ID' : 'INVALID_PACK_ID',
      `Invalid ${kind}`,
    );
  }
  if (kind === 'packId' && RESERVED_PACK_IDS.has(value.toLowerCase())) {
    throw new LocalPacksHttpError(
      400,
      'INVALID_PACK_ID',
      `Reserved packId "${value}" is not allowed`,
    );
  }
}

export async function resolveVerifiedBaseDir(localPacksDir: string): Promise<string> {
  try {
    const stat = await fs.stat(localPacksDir);
    if (!stat.isDirectory()) {
      throw new LocalPacksHttpError(
        400,
        'LOCAL_DIR_NOT_ACCESSIBLE',
        'Configured localPacksDir is not a directory',
      );
    }
    return await fs.realpath(localPacksDir);
  } catch (err) {
    if (err instanceof LocalPacksHttpError) throw err;
    throw new LocalPacksHttpError(
      400,
      'LOCAL_DIR_NOT_ACCESSIBLE',
      'Configured localPacksDir is not accessible on disk',
    );
  }
}

export async function resolveGameDir(
  realBaseDir: string,
  gameId: string,
  createIfMissing: boolean,
): Promise<{ exists: boolean; realGameDir: string }> {
  assertValidPathId(gameId, 'gameId');
  const candidate = path.join(realBaseDir, gameId);
  if (!isInsideStrictSubtree(realBaseDir, candidate)) {
    throw new LocalPacksHttpError(403, 'FORBIDDEN_PATH', 'Game directory escapes localPacksDir');
  }

  try {
    const lst = await fs.lstat(candidate);
    let realGameDir: string;
    try {
      realGameDir = await fs.realpath(candidate);
    } catch {
      throw new LocalPacksHttpError(403, 'FORBIDDEN_PATH', 'Game directory symlink escapes root');
    }
    if (!isInsideStrictSubtree(realBaseDir, realGameDir)) {
      throw new LocalPacksHttpError(403, 'FORBIDDEN_PATH', 'Game directory escapes localPacksDir');
    }
    if (!lst.isDirectory() && !(await fs.stat(realGameDir)).isDirectory()) {
      throw new LocalPacksHttpError(400, 'INVALID_GAME_ID', 'Game directory path is not a directory');
    }
    return { exists: true, realGameDir };
  } catch (err) {
    if (err instanceof LocalPacksHttpError) throw err;
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT') {
      throw err;
    }
    if (!createIfMissing) {
      return { exists: false, realGameDir: candidate };
    }
    await fs.mkdir(candidate, { recursive: true });
    const realGameDir = await fs.realpath(candidate);
    if (!isInsideStrictSubtree(realBaseDir, realGameDir)) {
      throw new LocalPacksHttpError(403, 'FORBIDDEN_PATH', 'Game directory escapes localPacksDir');
    }
    return { exists: true, realGameDir };
  }
}

export async function resolvePackTarget(
  realBaseDir: string,
  realGameDir: string,
  packId: string,
): Promise<{ targetPath: string; exists: boolean }> {
  assertValidPathId(packId, 'packId');
  const targetPath = path.join(realGameDir, `${packId}.tgp`);
  if (!isInsideStrictSubtree(realBaseDir, targetPath) || !isInsideStrictSubtree(realGameDir, targetPath)) {
    throw new LocalPacksHttpError(403, 'FORBIDDEN_PATH', 'Pack path escapes localPacksDir');
  }

  try {
    await fs.lstat(targetPath);
    let realTarget: string;
    try {
      realTarget = await fs.realpath(targetPath);
    } catch {
      throw new LocalPacksHttpError(403, 'FORBIDDEN_PATH', 'Pack symlink escapes localPacksDir');
    }
    if (!isInsideStrictSubtree(realBaseDir, realTarget) || !isInsideStrictSubtree(realGameDir, realTarget)) {
      throw new LocalPacksHttpError(403, 'FORBIDDEN_PATH', 'Pack symlink escapes localPacksDir');
    }
    const stat = await fs.stat(realTarget);
    if (!stat.isFile()) {
      throw new LocalPacksHttpError(400, 'INVALID_PACK_ID', 'Pack target is not a regular file');
    }
    return { targetPath: realTarget, exists: true };
  } catch (err) {
    if (err instanceof LocalPacksHttpError) throw err;
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') {
      return { targetPath, exists: false };
    }
    throw err;
  }
}

export async function listVerifiedGamePacks(
  realBaseDir: string,
  realGameDir: string,
  gameId: string,
  activePackId: string | null,
): Promise<StoredPackSummary[]> {
  const entries = await fs.readdir(realGameDir, { withFileTypes: true });
  const packs: StoredPackSummary[] = [];

  for (const entry of entries) {
    if (!entry.name.endsWith('.tgp') || entry.name.startsWith('.tmp-')) {
      continue;
    }
    const stem = entry.name.slice(0, -4);
    if (!isValidSlotId(stem) || RESERVED_PACK_IDS.has(stem.toLowerCase())) continue;

    const fullPath = path.join(realGameDir, entry.name);
    let realFile: string;
    try {
      realFile = await fs.realpath(fullPath);
    } catch {
      continue;
    }
    if (!isInsideStrictSubtree(realBaseDir, realFile)) {
      continue;
    }

    try {
      const stat = await fs.stat(realFile);
      if (!stat.isFile()) continue;
      const bytes = new Uint8Array(await fs.readFile(realFile));
      const verified = await decodeAndVerifyTgpPack(bytes, gameId);
      if (verified.manifest.packId !== stem) continue;
      packs.push({
        packId: verified.manifest.packId,
        gameId: verified.manifest.gameId,
        schemaVersion: verified.manifest.schemaVersion,
        name: verified.manifest.name,
        version: verified.manifest.version,
        defaultRenderMode: verified.manifest.defaultRenderMode,
        slotCount: Object.keys(verified.manifest.slotMappings).length,
        importedAt: stat.mtime.toISOString(),
        active: activePackId === verified.manifest.packId,
      });
    } catch {
      // Ignore unreadable or mismatched entries when listing directory.
    }
  }

  packs.sort((a, b) => a.packId.localeCompare(b.packId));
  return packs;
}
