import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  computeSha256Hex,
  isReservedModGameId,
  isSafeTgmFilePath,
  isValidSlotId,
  type TgmModData,
} from '@factory/asset-kit';
import { isInsideStrictSubtree } from '../local-pack-fs.js';

export const MOD_EXTRACTED_DIRNAME = '.extracted';

export class ModsHttpError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ModsHttpError';
    this.status = status;
    this.code = code;
  }
}

export function assertValidModGameId(gameId: string): void {
  if (
    gameId === '.' ||
    gameId.includes('..') ||
    gameId.includes('/') ||
    gameId.includes('\\') ||
    gameId.includes('\0')
  ) {
    throw new ModsHttpError(403, 'FORBIDDEN_PATH', 'Invalid gameId path segment');
  }
  if (!isValidSlotId(gameId) || isReservedModGameId(gameId)) {
    throw new ModsHttpError(400, 'INVALID_GAME_ID', `Invalid or reserved gameId "${gameId}"`);
  }
}

export async function resolveVerifiedModsDir(
  modsDir: string,
  createIfMissing: boolean,
): Promise<{ exists: boolean; realModsDir: string }> {
  const normalized = path.resolve(modsDir);
  try {
    const stat = await fs.stat(normalized);
    if (!stat.isDirectory()) {
      throw new ModsHttpError(400, 'MODS_DIR_INVALID', 'Configured modsDir is not a directory');
    }
    return { exists: true, realModsDir: await fs.realpath(normalized) };
  } catch (err) {
    if (err instanceof ModsHttpError) throw err;
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new ModsHttpError(400, 'MODS_DIR_INVALID', 'Configured modsDir is not accessible');
    }
    if (!createIfMissing) {
      return { exists: false, realModsDir: normalized };
    }
    await fs.mkdir(normalized, { recursive: true });
    return { exists: true, realModsDir: await fs.realpath(normalized) };
  }
}

export async function resolveSafeModArchivePath(
  realModsDir: string,
  gameId: string,
): Promise<{ exists: boolean; archivePath: string }> {
  assertValidModGameId(gameId);
  return resolveSafeModFileByFilename(realModsDir, `${gameId}.tgm`);
}

export async function resolveSafeModFileByFilename(
  realModsDir: string,
  filename: string,
): Promise<{ exists: boolean; archivePath: string }> {
  if (
    !filename ||
    !filename.endsWith('.tgm') ||
    filename.startsWith('.tmp-') ||
    filename === '.' ||
    filename === '..' ||
    filename.includes('..') ||
    filename.includes('/') ||
    filename.includes('\\') ||
    filename.includes('\0')
  ) {
    throw new ModsHttpError(403, 'FORBIDDEN_PATH', 'Invalid mod archive filename');
  }
  const candidate = path.join(realModsDir, filename);
  if (!isInsideStrictSubtree(realModsDir, candidate)) {
    throw new ModsHttpError(403, 'FORBIDDEN_PATH', 'Mod archive escapes modsDir');
  }
  try {
    const lst = await fs.lstat(candidate);
    if (lst.isSymbolicLink() || !lst.isFile()) {
      throw new ModsHttpError(403, 'FORBIDDEN_PATH', 'Mod archive must be a regular non-symlink file');
    }
    const realFile = await fs.realpath(candidate);
    if (!isInsideStrictSubtree(realModsDir, realFile)) {
      throw new ModsHttpError(403, 'FORBIDDEN_PATH', 'Mod archive escapes modsDir');
    }
    return { exists: true, archivePath: realFile };
  } catch (err) {
    if (err instanceof ModsHttpError) throw err;
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return { exists: false, archivePath: candidate };
    }
    throw err;
  }
}

function parseSemverParts(version: string): {
  core: [number, number, number];
  prerelease: string[];
} | null {
  const cleaned = version.trim().replace(/^v/i, '').split('+')[0] ?? '';
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(cleaned);
  if (!match) return null;
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4] ? match[4].split('.') : [],
  };
}

/**
 * Deterministic semantic version comparator (`> 0` means `a` is newer than `b`).
 * Falls back to lexicographical ordering when either version is non-semver.
 */
export function compareModVersions(a: string, b: string): number {
  if (a === b) return 0;
  const pa = parseSemverParts(a);
  const pb = parseSemverParts(b);
  if (!pa || !pb) {
    return a.localeCompare(b);
  }
  for (let i = 0; i < 3; i += 1) {
    if (pa.core[i]! !== pb.core[i]!) {
      return pa.core[i]! - pb.core[i]!;
    }
  }
  if (pa.prerelease.length === 0 && pb.prerelease.length === 0) return 0;
  if (pa.prerelease.length === 0) return 1;
  if (pb.prerelease.length === 0) return -1;
  const maxLen = Math.max(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < maxLen; i += 1) {
    const segA = pa.prerelease[i];
    const segB = pb.prerelease[i];
    if (segA === undefined) return -1;
    if (segB === undefined) return 1;
    const numA = /^\d+$/.test(segA) ? Number(segA) : null;
    const numB = /^\d+$/.test(segB) ? Number(segB) : null;
    if (numA !== null && numB !== null) {
      if (numA !== numB) return numA - numB;
    } else if (numA !== null) {
      return -1;
    } else if (numB !== null) {
      return 1;
    } else {
      const cmp = segA.localeCompare(segB);
      if (cmp !== 0) return cmp;
    }
  }
  return 0;
}

async function resolveSafeDirectoryChild(
  rootDir: string,
  parentDir: string,
  segment: string,
  createIfMissing: boolean,
): Promise<{ exists: boolean; realDir: string }> {
  const candidate = path.join(parentDir, segment);
  if (!isInsideStrictSubtree(rootDir, candidate) || !isInsideStrictSubtree(parentDir, candidate)) {
    throw new ModsHttpError(403, 'FORBIDDEN_PATH', `Directory "${segment}" escapes modsDir`);
  }
  try {
    const lst = await fs.lstat(candidate);
    if (lst.isSymbolicLink() || !lst.isDirectory()) {
      throw new ModsHttpError(403, 'FORBIDDEN_PATH', `Directory "${segment}" cannot be a symlink`);
    }
    const realDir = await fs.realpath(candidate);
    if (!isInsideStrictSubtree(rootDir, realDir) || !isInsideStrictSubtree(parentDir, realDir)) {
      throw new ModsHttpError(403, 'FORBIDDEN_PATH', `Directory "${segment}" escapes modsDir`);
    }
    return { exists: true, realDir };
  } catch (err) {
    if (err instanceof ModsHttpError) throw err;
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    if (!createIfMissing) {
      return { exists: false, realDir: candidate };
    }
    await fs.mkdir(candidate);
    const lst = await fs.lstat(candidate);
    if (lst.isSymbolicLink() || !lst.isDirectory()) {
      throw new ModsHttpError(403, 'FORBIDDEN_PATH', `Directory "${segment}" is invalid`);
    }
    const realDir = await fs.realpath(candidate);
    if (!isInsideStrictSubtree(rootDir, realDir) || !isInsideStrictSubtree(parentDir, realDir)) {
      throw new ModsHttpError(403, 'FORBIDDEN_PATH', `Directory "${segment}" escapes modsDir`);
    }
    return { exists: true, realDir };
  }
}

export async function writeExtractedModRevision(
  realModsDir: string,
  gameId: string,
  verified: TgmModData,
): Promise<{ revision: string; revDir: string }> {
  assertValidModGameId(gameId);
  const { realDir: extractedRoot } = await resolveSafeDirectoryChild(
    realModsDir,
    realModsDir,
    MOD_EXTRACTED_DIRNAME,
    true,
  );
  const { realDir: gameExtractedDir } = await resolveSafeDirectoryChild(
    realModsDir,
    extractedRoot,
    gameId,
    true,
  );
  const revision = `rev-${crypto.randomUUID()}`;
  const { realDir: revDir } = await resolveSafeDirectoryChild(
    realModsDir,
    gameExtractedDir,
    revision,
    true,
  );

  try {
    for (const [relPath, fileBytes] of Object.entries(verified.files)) {
      if (!isSafeTgmFilePath(relPath)) {
        throw new ModsHttpError(403, 'FORBIDDEN_PATH', `Unsafe mod file path "${relPath}"`);
      }
      const parts = relPath.split('/');
      let curDir = revDir;
      for (let i = 0; i < parts.length - 1; i += 1) {
        const next = await resolveSafeDirectoryChild(revDir, curDir, parts[i]!, true);
        curDir = next.realDir;
      }
      const targetFile = path.join(curDir, parts[parts.length - 1]!);
      if (!isInsideStrictSubtree(revDir, targetFile)) {
        throw new ModsHttpError(403, 'FORBIDDEN_PATH', `File "${relPath}" escapes revision dir`);
      }
      await fs.writeFile(targetFile, fileBytes);
    }
    return { revision, revDir };
  } catch (err) {
    await fs.rm(revDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}

export async function removeExtractedModDir(
  realModsDir: string,
  gameId: string,
  specificRevision?: string,
): Promise<void> {
  assertValidModGameId(gameId);
  const extractedRoot = await resolveSafeDirectoryChild(
    realModsDir,
    realModsDir,
    MOD_EXTRACTED_DIRNAME,
    false,
  );
  if (!extractedRoot.exists) return;
  const gameExtractedDir = await resolveSafeDirectoryChild(
    realModsDir,
    extractedRoot.realDir,
    gameId,
    false,
  );
  if (!gameExtractedDir.exists) return;

  if (specificRevision) {
    const revDir = await resolveSafeDirectoryChild(
      realModsDir,
      gameExtractedDir.realDir,
      specificRevision,
      false,
    );
    if (revDir.exists) {
      await fs.rm(revDir.realDir, { recursive: true, force: true });
    }
    return;
  }

  await fs.rm(gameExtractedDir.realDir, { recursive: true, force: true });
}

export async function readVerifiedExtractedFile(
  realModsDir: string,
  gameId: string,
  revision: string,
  relPath: string,
  expectedSha256: string,
): Promise<Uint8Array | null> {
  assertValidModGameId(gameId);
  if (!isSafeTgmFilePath(relPath)) {
    throw new ModsHttpError(403, 'FORBIDDEN_PATH', `Unsafe mod file path "${relPath}"`);
  }
  const extractedRoot = await resolveSafeDirectoryChild(
    realModsDir,
    realModsDir,
    MOD_EXTRACTED_DIRNAME,
    false,
  );
  if (!extractedRoot.exists) return null;
  const gameDir = await resolveSafeDirectoryChild(
    realModsDir,
    extractedRoot.realDir,
    gameId,
    false,
  );
  if (!gameDir.exists) return null;
  const revDir = await resolveSafeDirectoryChild(realModsDir, gameDir.realDir, revision, false);
  if (!revDir.exists) return null;

  const parts = relPath.split('/');
  let curDir = revDir.realDir;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const next = await resolveSafeDirectoryChild(revDir.realDir, curDir, parts[i]!, false);
    if (!next.exists) return null;
    curDir = next.realDir;
  }
  const filePath = path.join(curDir, parts[parts.length - 1]!);
  try {
    const lst = await fs.lstat(filePath);
    if (lst.isSymbolicLink() || !lst.isFile()) {
      throw new ModsHttpError(403, 'FORBIDDEN_PATH', 'Mod file cannot be a symlink');
    }
    const realFile = await fs.realpath(filePath);
    if (!isInsideStrictSubtree(revDir.realDir, realFile)) {
      throw new ModsHttpError(403, 'FORBIDDEN_PATH', 'Mod file escapes revision dir');
    }
    const bytes = new Uint8Array(await fs.readFile(realFile));
    const actualSha = await computeSha256Hex(bytes);
    if (actualSha !== expectedSha256.toLowerCase()) {
      throw new ModsHttpError(500, 'MOD_INTEGRITY_ERROR', `Integrity mismatch for "${relPath}"`);
    }
    return bytes;
  } catch (err) {
    if (err instanceof ModsHttpError) throw err;
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}
