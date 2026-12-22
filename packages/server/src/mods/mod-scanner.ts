import fs from 'node:fs/promises';
import {
  decodeAndVerifyTgmMod,
  isReservedModGameId,
  isValidSlotId,
  type TgmModData,
} from '@factory/asset-kit';
import { compareModVersions, resolveSafeModFileByFilename } from './mod-fs.js';

export interface ScannedArchiveCacheEntry {
  mtimeMs: number;
  size: number;
  gameId: string;
  version: string;
}

export interface ScannedModCandidate {
  gameId: string;
  version: string;
  archivePath: string;
  mtimeMs: number;
  size: number;
  bytes?: Uint8Array;
  verified?: TgmModData;
}

export interface InstalledArchiveSnapshot {
  gameId: string;
  version: string;
  archivePath: string;
  mtimeMs: number;
  size: number;
}

function isBetterCandidate(next: ScannedModCandidate, current: ScannedModCandidate): boolean {
  const verCmp = compareModVersions(next.version, current.version);
  if (verCmp !== 0) return verCmp > 0;
  if (next.mtimeMs !== current.mtimeMs) return next.mtimeMs > current.mtimeMs;
  return next.archivePath.localeCompare(current.archivePath) > 0;
}

/**
 * Scans all regular `.tgm` files inside `realModsDir` (including versioned filenames such as
 * `<gameId>-v<semver>.tgm`), verifies metadata via cache or archive decode, and selects the
 * single highest-version winning archive per `gameId`.
 */
export async function scanBestModArchivesInDir(
  realModsDir: string,
  options: {
    installedSnapshots: readonly InstalledArchiveSnapshot[];
    cache: Map<string, ScannedArchiveCacheEntry>;
    isBuiltIn: (gameId: string) => boolean;
  },
): Promise<Map<string, ScannedModCandidate>> {
  const entries = await fs.readdir(realModsDir, { withFileTypes: true });
  const activePaths = new Set<string>();
  const bestByGameId = new Map<string, ScannedModCandidate>();

  for (const entry of entries) {
    if (!entry.name.endsWith('.tgm') || entry.name.startsWith('.tmp-')) continue;
    try {
      const target = await resolveSafeModFileByFilename(realModsDir, entry.name);
      if (!target.exists) continue;
      activePaths.add(target.archivePath);
      const stat = await fs.stat(target.archivePath);

      let candidate: ScannedModCandidate | null = null;
      for (const snap of options.installedSnapshots) {
        if (
          snap.archivePath === target.archivePath &&
          snap.mtimeMs === stat.mtimeMs &&
          snap.size === stat.size
        ) {
          candidate = {
            gameId: snap.gameId,
            version: snap.version,
            archivePath: target.archivePath,
            mtimeMs: stat.mtimeMs,
            size: stat.size,
          };
          break;
        }
      }

      if (!candidate) {
        const cached = options.cache.get(target.archivePath);
        if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
          candidate = {
            gameId: cached.gameId,
            version: cached.version,
            archivePath: target.archivePath,
            mtimeMs: stat.mtimeMs,
            size: stat.size,
          };
        }
      }

      if (!candidate) {
        const bytes = new Uint8Array(await fs.readFile(target.archivePath));
        const verified = await decodeAndVerifyTgmMod(bytes);
        const { gameId, version } = verified.manifest;
        if (!isValidSlotId(gameId) || isReservedModGameId(gameId) || options.isBuiltIn(gameId)) {
          continue;
        }
        options.cache.set(target.archivePath, {
          mtimeMs: stat.mtimeMs,
          size: stat.size,
          gameId,
          version,
        });
        candidate = {
          gameId,
          version,
          archivePath: target.archivePath,
          mtimeMs: stat.mtimeMs,
          size: stat.size,
          bytes,
          verified,
        };
      }

      if (
        !isValidSlotId(candidate.gameId) ||
        isReservedModGameId(candidate.gameId) ||
        options.isBuiltIn(candidate.gameId)
      ) {
        continue;
      }

      const prevBest = bestByGameId.get(candidate.gameId);
      if (!prevBest || isBetterCandidate(candidate, prevBest)) {
        bestByGameId.set(candidate.gameId, candidate);
      }
    } catch {
      // Skip corrupted, symlinked, or incompatible .tgm archives during directory scan.
    }
  }

  for (const cachedPath of Array.from(options.cache.keys())) {
    if (!activePaths.has(cachedPath)) {
      options.cache.delete(cachedPath);
    }
  }

  return bestByGameId;
}

/**
 * Removes every regular `.tgm` archive in `realModsDir` whose manifest belongs to `gameId`,
 * optionally retaining `keepArchivePath` (used when an explicit UI upload replaces older files).
 */
export async function removeMatchingModArchivesInDir(
  realModsDir: string,
  gameId: string,
  cache: Map<string, ScannedArchiveCacheEntry>,
  keepArchivePath?: string,
): Promise<void> {
  const entries = await fs.readdir(realModsDir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.name.endsWith('.tgm') || entry.name.startsWith('.tmp-')) continue;
    try {
      const safe = await resolveSafeModFileByFilename(realModsDir, entry.name);
      if (!safe.exists || safe.archivePath === keepArchivePath) continue;
      const stat = await fs.stat(safe.archivePath);
      const cached = cache.get(safe.archivePath);
      let fileGameId =
        cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size
          ? cached.gameId
          : null;
      if (!fileGameId) {
        const bytes = new Uint8Array(await fs.readFile(safe.archivePath));
        const verified = await decodeAndVerifyTgmMod(bytes);
        fileGameId = verified.manifest.gameId;
      }
      if (fileGameId === gameId) {
        await fs.rm(safe.archivePath, { force: true });
        cache.delete(safe.archivePath);
      }
    } catch {
      // Ignore unreadable or symlinked entries while cleaning up stale archives.
    }
  }
}
