import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  decodeAndVerifyTgmMod,
  type InstalledModSummary,
  type TgmManifest,
  type TgmModData,
} from '@factory/asset-kit';
import { withPathLock } from '../local-pack-slots.js';
import type { ErasedGameDefinition, GameRegistry } from '../registry.js';
import type { RoomManager } from '../room-manager.js';
import {
  ModsHttpError,
  assertValidModGameId,
  readVerifiedExtractedFile,
  removeExtractedModDir,
  resolveSafeModArchivePath,
  resolveVerifiedModsDir,
  writeExtractedModRevision,
} from './mod-fs.js';
import {
  removeMatchingModArchivesInDir,
  scanBestModArchivesInDir,
  type ScannedArchiveCacheEntry,
} from './mod-scanner.js';

export type ModClientEntryKey = 'app' | 'prototype' | 'preview' | 'publicSummary';

interface InstalledModRuntime {
  summary: InstalledModSummary;
  manifest: TgmManifest;
  modsDir: string;
  revision: string;
  revDir: string;
  archivePath: string;
  mtimeMs: number;
  size: number;
}

export interface ModManagerOptions {
  registry: GameRegistry;
  roomManager: RoomManager;
  modsDir?: string;
  dbPath?: string;
}

function validateLoadedGameDefinition(
  modExports: unknown,
  expectedGameId: string,
  manifest: TgmManifest,
): ErasedGameDefinition {
  if (typeof modExports !== 'object' || modExports === null) {
    throw new ModsHttpError(400, 'INVALID_RULES_EXPORT', 'rules.mjs did not export a module object');
  }
  const ns = modExports as Record<string, unknown>;
  const candidate = ns.gameDefinition ?? ns.default;
  if (typeof candidate !== 'object' || candidate === null) {
    throw new ModsHttpError(
      400,
      'INVALID_RULES_EXPORT',
      'rules.mjs must export default or gameDefinition object',
    );
  }
  const def = candidate as Record<string, unknown>;
  if (def.id !== expectedGameId) {
    throw new ModsHttpError(
      400,
      'INVALID_RULES_EXPORT',
      `rules.mjs definition.id "${String(def.id)}" does not match manifest gameId "${expectedGameId}"`,
    );
  }
  if (def.minPlayers !== manifest.minPlayers || def.maxPlayers !== manifest.maxPlayers) {
    throw new ModsHttpError(
      400,
      'INVALID_RULES_EXPORT',
      'rules.mjs minPlayers/maxPlayers must match mod-manifest.json',
    );
  }
  const requiredFns = [
    'createInitialState',
    'validateAction',
    'getLegalActions',
    'applyAction',
    'projectPlayerView',
    'getOutcome',
    'getActivePlayerId',
  ] as const;
  for (const fnName of requiredFns) {
    if (typeof def[fnName] !== 'function') {
      throw new ModsHttpError(
        400,
        'INVALID_RULES_EXPORT',
        `rules.mjs GameDefinition is missing required function "${fnName}"`,
      );
    }
  }
  return candidate as ErasedGameDefinition;
}

function buildInstalledModSummary(
  verified: TgmModData,
  installedAt: string,
): InstalledModSummary {
  const { manifest } = verified;
  return {
    gameId: manifest.gameId,
    title: manifest.title,
    subtitle: manifest.subtitle,
    playerRange: manifest.playerRange,
    minPlayers: manifest.minPlayers,
    maxPlayers: manifest.maxPlayers,
    rendererKind: manifest.rendererKind,
    version: manifest.version,
    sdkVersion: manifest.sdkVersion,
    profile: manifest.profile,
    hasApp: Boolean(manifest.entries.app),
    hasPrototype: Boolean(manifest.entries.prototype),
    hasPreview: Boolean(manifest.entries.preview),
    entries: { ...manifest.entries },
    slots: structuredClone(verified.slots),
    ...(verified.publicSummary ? { publicSummary: structuredClone(verified.publicSummary) } : {}),
    playtestScenarios: [...manifest.playtestScenarios],
    archiveSha256: verified.archiveSha256,
    installedAt,
    source: 'server',
    onlineCapable: Boolean(manifest.entries.app),
  };
}

/**
 * Manages server-side `.tgm` Mod storage, verification, extraction, dynamic ESM rules loading,
 * GameRegistry synchronization, and safe client bundle serving.
 * All directory mutations and scans serialize through one per-instance FIFO lock to eliminate races.
 */
export class ModManager {
  private readonly registry: GameRegistry;
  private readonly roomManager: RoomManager;
  private readonly defaultModsDir: string;
  private readonly ownsDefaultTempDir: boolean;
  private readonly managerLockKey: string;
  private activeModsDir: string;
  private readonly installed = new Map<string, InstalledModRuntime>();
  private readonly scannedArchiveCache = new Map<string, ScannedArchiveCacheEntry>();

  constructor(options: ModManagerOptions) {
    this.registry = options.registry;
    this.roomManager = options.roomManager;
    this.managerLockKey = `mod-manager:${crypto.randomUUID()}`;
    if (options.modsDir && options.modsDir.trim() !== '') {
      this.defaultModsDir = path.resolve(options.modsDir.trim());
      this.ownsDefaultTempDir = false;
    } else if (options.dbPath && options.dbPath !== ':memory:') {
      this.defaultModsDir = path.join(path.dirname(path.resolve(options.dbPath)), 'mods');
      this.ownsDefaultTempDir = false;
    } else {
      this.defaultModsDir = path.join(os.tmpdir(), `tgf-mods-${crypto.randomUUID()}`);
      this.ownsDefaultTempDir = true;
    }
    this.activeModsDir = this.defaultModsDir;
  }

  getModsDir(): string {
    return this.activeModsDir;
  }

  isUsingCustomDir(): boolean {
    return this.activeModsDir !== this.defaultModsDir;
  }

  listMods(): InstalledModSummary[] {
    return Array.from(this.installed.values())
      .map((item) => item.summary)
      .sort((a, b) => a.gameId.localeCompare(b.gameId));
  }

  getMod(gameId: string): InstalledModSummary | null {
    return this.installed.get(gameId)?.summary ?? null;
  }

  async setModsDir(nextDir: string | null): Promise<InstalledModSummary[]> {
    return withPathLock(this.managerLockKey, async () => {
      const resolved =
        nextDir && nextDir.trim() !== '' ? path.resolve(nextDir.trim()) : this.defaultModsDir;
      this.activeModsDir = resolved;
      return this.scanModsDirLocked();
    });
  }

  private async loadExtractedRules(
    revDir: string,
    verified: TgmModData,
  ): Promise<ErasedGameDefinition> {
    const rulesAbsPath = path.join(revDir, ...verified.manifest.entries.rules.split('/'));
    const moduleUrl = `${pathToFileURL(rulesAbsPath).href}?rev=${encodeURIComponent(path.basename(revDir))}`;
    let imported: unknown;
    try {
      imported = await import(moduleUrl);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new ModsHttpError(
        400,
        'RULES_LOAD_FAILED',
        `Failed to load mod rules.mjs for "${verified.manifest.gameId}": ${detail}`,
      );
    }
    return validateLoadedGameDefinition(imported, verified.manifest.gameId, verified.manifest);
  }

  private async activateModArchiveLocked(
    realModsDir: string,
    archivePath: string,
    bytes: Uint8Array,
    verified: TgmModData,
    writeArchiveFile: boolean,
  ): Promise<{ summary: InstalledModSummary; upgraded: boolean }> {
    const { gameId } = verified.manifest;
    if (this.registry.isBuiltIn(gameId)) {
      throw new ModsHttpError(
        409,
        'BUILTIN_GAME_CONFLICT',
        `Mod gameId "${gameId}" conflicts with a built-in platform game`,
      );
    }

    const previous = this.installed.get(gameId);
    const { revision, revDir } = await writeExtractedModRevision(realModsDir, gameId, verified);

    try {
      const definition = await this.loadExtractedRules(revDir, verified);

      let stat: { mtimeMs: number; size: number; mtime: Date };
      if (writeArchiveFile) {
        const tmpArchive = path.join(realModsDir, `.tmp-${gameId}-${crypto.randomUUID()}.tgm`);
        try {
          await fs.writeFile(tmpArchive, bytes);
          stat = await fs.stat(tmpArchive);
          await fs.rename(tmpArchive, archivePath);
        } catch (err) {
          await fs.rm(tmpArchive, { force: true }).catch(() => {});
          throw err;
        }
      } else {
        stat = await fs.stat(archivePath);
      }

      const summary = buildInstalledModSummary(verified, stat.mtime.toISOString());

      this.registry.register(definition);
      this.installed.set(gameId, {
        summary,
        manifest: verified.manifest,
        modsDir: realModsDir,
        revision,
        revDir,
        archivePath,
        mtimeMs: stat.mtimeMs,
        size: stat.size,
      });

      if (previous && previous.revision !== revision && !this.roomManager.hasActiveRoomForGame(gameId)) {
        await removeExtractedModDir(previous.modsDir, gameId, previous.revision).catch(() => {});
      }

      return { summary, upgraded: Boolean(previous) };
    } catch (err) {
      await removeExtractedModDir(realModsDir, gameId, revision).catch(() => {});
      throw err;
    }
  }

  async importModBytes(
    bytes: Uint8Array,
  ): Promise<{ summary: InstalledModSummary; upgraded: boolean }> {
    const verified = await decodeAndVerifyTgmMod(bytes);
    const { gameId } = verified.manifest;
    assertValidModGameId(gameId);
    if (this.registry.isBuiltIn(gameId)) {
      throw new ModsHttpError(
        409,
        'BUILTIN_GAME_CONFLICT',
        `Mod gameId "${gameId}" conflicts with a built-in platform game`,
      );
    }

    return withPathLock(this.managerLockKey, async () => {
      const { realModsDir } = await resolveVerifiedModsDir(this.activeModsDir, true);
      const target = await resolveSafeModArchivePath(realModsDir, gameId);
      const result = await this.activateModArchiveLocked(
        realModsDir,
        target.archivePath,
        bytes,
        verified,
        true,
      );
      const activeRuntime = this.installed.get(gameId);
      if (activeRuntime) {
        this.scannedArchiveCache.set(target.archivePath, {
          mtimeMs: activeRuntime.mtimeMs,
          size: activeRuntime.size,
          gameId,
          version: verified.manifest.version,
        });
      }
      await removeMatchingModArchivesInDir(
        realModsDir,
        gameId,
        this.scannedArchiveCache,
        target.archivePath,
      );
      return result;
    });
  }

  private async scanModsDirLocked(): Promise<InstalledModSummary[]> {
    const dirInfo = await resolveVerifiedModsDir(this.activeModsDir, false);
    const seenIds = new Set<string>();

    if (dirInfo.exists) {
      const installedSnapshots = Array.from(this.installed.values()).map((rt) => ({
        gameId: rt.manifest.gameId,
        version: rt.manifest.version,
        archivePath: rt.archivePath,
        mtimeMs: rt.mtimeMs,
        size: rt.size,
      }));
      const bestByGameId = await scanBestModArchivesInDir(dirInfo.realModsDir, {
        installedSnapshots,
        cache: this.scannedArchiveCache,
        isBuiltIn: (id) => this.registry.isBuiltIn(id),
      });

      for (const [gameId, winner] of bestByGameId.entries()) {
        try {
          const existing = this.installed.get(gameId);
          if (
            existing &&
            existing.archivePath === winner.archivePath &&
            existing.mtimeMs === winner.mtimeMs &&
            existing.size === winner.size
          ) {
            seenIds.add(gameId);
            continue;
          }
          const bytes = winner.bytes ?? new Uint8Array(await fs.readFile(winner.archivePath));
          const verified = winner.verified ?? (await decodeAndVerifyTgmMod(bytes));
          if (verified.manifest.gameId !== gameId) continue;
          await this.activateModArchiveLocked(
            dirInfo.realModsDir,
            winner.archivePath,
            bytes,
            verified,
            false,
          );
          seenIds.add(gameId);
        } catch {
          // Skip archive that fails rules validation during directory scan.
        }
      }
    }

    for (const [gameId] of Array.from(this.installed.entries())) {
      if (seenIds.has(gameId)) continue;
      if (this.roomManager.hasActiveRoomForGame(gameId)) continue;
      this.installed.delete(gameId);
      if (!this.registry.isBuiltIn(gameId)) {
        this.registry.unregister(gameId);
      }
    }

    return this.listMods();
  }

  async scanModsDir(): Promise<InstalledModSummary[]> {
    return withPathLock(this.managerLockKey, () => this.scanModsDirLocked());
  }

  async deleteMod(gameId: string): Promise<void> {
    assertValidModGameId(gameId);
    if (this.registry.isBuiltIn(gameId)) {
      throw new ModsHttpError(
        403,
        'BUILTIN_GAME_CONFLICT',
        `Cannot uninstall built-in platform game "${gameId}"`,
      );
    }

    await withPathLock(this.managerLockKey, async () => {
      if (this.roomManager.hasActiveRoomForGame(gameId)) {
        throw new ModsHttpError(
          409,
          'MOD_IN_USE',
          `Mod "${gameId}" is currently used by an active room`,
        );
      }
      const existing = this.installed.get(gameId);
      const targetModsDir = existing?.modsDir ?? this.activeModsDir;
      const dirInfo = await resolveVerifiedModsDir(targetModsDir, false);
      if (dirInfo.exists) {
        const target = await resolveSafeModArchivePath(dirInfo.realModsDir, gameId);
        if (target.exists) {
          await fs.rm(target.archivePath, { force: true });
          this.scannedArchiveCache.delete(target.archivePath);
        }
        await removeMatchingModArchivesInDir(dirInfo.realModsDir, gameId, this.scannedArchiveCache);
        await removeExtractedModDir(dirInfo.realModsDir, gameId).catch((err) => {
          if (err instanceof ModsHttpError) throw err;
        });
      }
      this.installed.delete(gameId);
      if (!this.registry.isBuiltIn(gameId)) {
        this.registry.unregister(gameId);
      }
    });
  }

  async readClientEntryFile(
    gameId: string,
    entryKey: ModClientEntryKey,
  ): Promise<{ bytes: Uint8Array; contentType: string; archiveSha256: string } | null> {
    assertValidModGameId(gameId);
    const runtime = this.installed.get(gameId);
    if (!runtime) return null;

    const relPath = runtime.manifest.entries[entryKey];
    if (!relPath) return null;
    if (relPath === runtime.manifest.entries.rules || !relPath.startsWith('client/')) {
      throw new ModsHttpError(403, 'FORBIDDEN_PATH', 'Client endpoint cannot serve non-client file');
    }
    const digest = runtime.manifest.files[relPath];
    if (!digest) return null;

    const dirInfo = await resolveVerifiedModsDir(runtime.modsDir, false);
    if (!dirInfo.exists) return null;

    const bytes = await readVerifiedExtractedFile(
      dirInfo.realModsDir,
      gameId,
      runtime.revision,
      relPath,
      digest.sha256,
    );
    if (!bytes) return null;

    const contentType = relPath.endsWith('.json')
      ? 'application/json; charset=utf-8'
      : 'text/javascript; charset=utf-8';
    return { bytes, contentType, archiveSha256: runtime.summary.archiveSha256 };
  }

  async close(): Promise<void> {
    if (this.ownsDefaultTempDir) {
      await fs.rm(this.defaultModsDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}
