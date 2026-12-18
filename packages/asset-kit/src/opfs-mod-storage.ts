import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import {
  OpfsStorageUnsupportedError,
  assertSafeOpfsSegment,
  defaultGetOpfsRootDirectory,
  defaultPersistOpfsStorage,
  generateRevisionId,
  getOptionalOpfsDirectory,
  isOpfsStorageSupported,
  writeSlotFileToOpfsDir,
  type OpfsDirectoryLike,
} from './opfs-helpers.js';
import type { GameSlotsManifest } from './schema.js';
import { computeSha256Hex } from './tgp.js';
import { decodeAndVerifyTgmMod, type TgmModData } from './tgm.js';
import {
  TgmValidationError,
  isSafeTgmFilePath,
  type InstalledModSummary,
  type ModStorage,
  type TgmManifest,
  type TgmPublicSummary,
} from './tgm-schema.js';

export interface OpfsModStorageOptions {
  dbName?: string;
  getRootDirectory?: () => Promise<OpfsDirectoryLike>;
  persistStorage?: () => Promise<boolean>;
}

interface StoredModMetaRecord {
  gameId: string;
  manifest: TgmManifest;
  slots: GameSlotsManifest;
  publicSummary?: TgmPublicSummary;
  archiveSha256: string;
  installedAt: string;
  opfsRevision: string;
}

interface OpfsModDbSchema extends DBSchema {
  modMetas: {
    key: string;
    value: StoredModMetaRecord;
  };
}

const OPFS_MODS_ROOT_SEGMENT = 'tgm-mods';

function toSummary(
  record: {
    manifest: TgmManifest;
    slots: GameSlotsManifest;
    publicSummary?: TgmPublicSummary;
    archiveSha256: string;
    installedAt: string;
  },
  source: 'opfs' | 'memory',
): InstalledModSummary {
  const { manifest } = record;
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
    slots: structuredClone(record.slots),
    ...(record.publicSummary ? { publicSummary: structuredClone(record.publicSummary) } : {}),
    playtestScenarios: [...manifest.playtestScenarios],
    archiveSha256: record.archiveSha256,
    installedAt: record.installedAt,
    source,
    onlineCapable: false,
  };
}

/**
 * Injective encoding from relative POSIX mod path to single OPFS filename.
 * Escapes `_` as `_u` and `/` as `_s` so `client/a/b.mjs` and `client/a__b.mjs` never collide.
 */
function encodeModFileKey(relPath: string): string {
  return relPath.replace(/_/g, '_u').replace(/\//g, '_s');
}

/**
 * Modern browser ModStorage backed by OPFS (mod JS bundles in immutable revision dirs)
 * + IndexedDB (lightweight metadata index only; zero bundle binaries in IDB).
 */
export function createOpfsModStorage(options?: OpfsModStorageOptions): ModStorage {
  const dbName = options?.dbName ?? 'factory-game-mods-v1';
  const getRootDirectory = options?.getRootDirectory ?? defaultGetOpfsRootDirectory;
  const persistStorage = options?.persistStorage ?? defaultPersistOpfsStorage;
  let dbPromise: Promise<IDBPDatabase<OpfsModDbSchema>> | null = null;
  let persistenceRequested = false;
  const writeQueues = new Map<string, Promise<unknown>>();

  function serializeModWrite<T>(gameId: string, fn: () => Promise<T>): Promise<T> {
    const prev = writeQueues.get(gameId) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(fn);
    const tracked = next.catch(() => undefined).finally(() => {
      if (writeQueues.get(gameId) === tracked) {
        writeQueues.delete(gameId);
      }
    });
    writeQueues.set(gameId, tracked);
    return next;
  }

  function ensureSupported(): void {
    if (typeof globalThis.indexedDB === 'undefined') {
      throw new OpfsStorageUnsupportedError();
    }
    if (!options?.getRootDirectory && !isOpfsStorageSupported()) {
      throw new OpfsStorageUnsupportedError();
    }
  }

  function getDb(): Promise<IDBPDatabase<OpfsModDbSchema>> {
    ensureSupported();
    if (!dbPromise) {
      dbPromise = openDB<OpfsModDbSchema>(dbName, 1, {
        upgrade(db) {
          if (!db.objectStoreNames.contains('modMetas')) {
            db.createObjectStore('modMetas', { keyPath: 'gameId' });
          }
        },
      }).catch((err) => {
        dbPromise = null;
        throw err;
      });
    }
    return dbPromise;
  }

  return {
    kind: 'opfs',

    async importMod(bytes: Uint8Array): Promise<InstalledModSummary> {
      ensureSupported();
      const verified = await decodeAndVerifyTgmMod(bytes);
      const { gameId } = verified.manifest;
      assertSafeOpfsSegment(gameId, 'gameId');

      return serializeModWrite(gameId, async () => {
        if (!persistenceRequested) {
          persistenceRequested = true;
          await persistStorage().catch(() => false);
        }

        const db = await getDb();
        const existing = await db.get('modMetas', gameId);
        const revision = generateRevisionId();

        const root = await getRootDirectory();
        const modsRoot = await root.getDirectoryHandle(OPFS_MODS_ROOT_SEGMENT, { create: true });
        const gameDir = await modsRoot.getDirectoryHandle(gameId, { create: true });
        const revDir = await gameDir.getDirectoryHandle(revision, { create: true });

        try {
          for (const [relPath, fileBytes] of Object.entries(verified.files)) {
            await writeSlotFileToOpfsDir(revDir, encodeModFileKey(relPath), fileBytes);
          }

          const record: StoredModMetaRecord = {
            gameId,
            manifest: structuredClone(verified.manifest),
            slots: structuredClone(verified.slots),
            ...(verified.publicSummary
              ? { publicSummary: structuredClone(verified.publicSummary) }
              : {}),
            archiveSha256: verified.archiveSha256,
            installedAt: new Date().toISOString(),
            opfsRevision: revision,
          };

          await db.put('modMetas', record);

          if (existing && existing.opfsRevision !== revision) {
            await gameDir.removeEntry(existing.opfsRevision, { recursive: true }).catch(() => {});
          }

          return toSummary(record, 'opfs');
        } catch (err) {
          await gameDir.removeEntry(revision, { recursive: true }).catch(() => {});
          throw err;
        }
      });
    },

    async listMods(): Promise<InstalledModSummary[]> {
      const db = await getDb();
      const records = await db.getAll('modMetas');
      return records
        .map((rec) => toSummary(rec, 'opfs'))
        .sort((a, b) => a.gameId.localeCompare(b.gameId));
    },

    async getModFile(gameId: string, relPath: string): Promise<Uint8Array | null> {
      assertSafeOpfsSegment(gameId, 'gameId');
      if (!isSafeTgmFilePath(relPath)) {
        throw new TgmValidationError('PATH_TRAVERSAL', `Unsafe mod file path "${relPath}"`);
      }
      return serializeModWrite(gameId, async () => {
        const db = await getDb();
        const record = await db.get('modMetas', gameId);
        if (!record || !Object.hasOwn(record.manifest.files, relPath)) {
          return null;
        }
        const expected = record.manifest.files[relPath]!;
        const root = await getRootDirectory();
        const modsRoot = await getOptionalOpfsDirectory(root, OPFS_MODS_ROOT_SEGMENT);
        const gameDir = modsRoot ? await getOptionalOpfsDirectory(modsRoot, gameId) : null;
        const revDir = gameDir ? await getOptionalOpfsDirectory(gameDir, record.opfsRevision) : null;
        if (!revDir) {
          throw new TgmValidationError(
            'MISSING_FILE',
            `Stored OPFS directory missing for mod "${gameId}"`,
          );
        }

        let handle;
        try {
          handle = await revDir.getFileHandle(encodeModFileKey(relPath), { create: false });
        } catch {
          throw new TgmValidationError(
            'MISSING_FILE',
            `Stored OPFS file "${relPath}" missing for mod "${gameId}"`,
          );
        }
        const file = await handle.getFile();
        const bytes = new Uint8Array(await file.arrayBuffer());
        const actualSha = await computeSha256Hex(bytes);
        if (actualSha !== expected.sha256.toLowerCase()) {
          throw new TgmValidationError(
            'CHECKSUM_MISMATCH',
            `Stored OPFS file "${relPath}" checksum mismatch for mod "${gameId}"`,
          );
        }
        return bytes;
      });
    },

    async deleteMod(gameId: string): Promise<void> {
      assertSafeOpfsSegment(gameId, 'gameId');
      return serializeModWrite(gameId, async () => {
        const db = await getDb();
        await db.delete('modMetas', gameId);
        try {
          const root = await getRootDirectory();
          const modsRoot = await getOptionalOpfsDirectory(root, OPFS_MODS_ROOT_SEGMENT);
          if (modsRoot) {
            await modsRoot.removeEntry(gameId, { recursive: true }).catch(() => {});
          }
        } catch {
          // Best-effort OPFS cleanup if already absent.
        }
      });
    },
  };
}

/**
 * In-memory ModStorage for headless unit and integration tests.
 */
export function createMemoryModStorage(): ModStorage {
  const mods = new Map<string, { data: TgmModData; installedAt: string }>();

  return {
    kind: 'memory',

    async importMod(bytes: Uint8Array): Promise<InstalledModSummary> {
      const data = await decodeAndVerifyTgmMod(bytes);
      const installedAt = new Date().toISOString();
      mods.set(data.manifest.gameId, { data, installedAt });
      return toSummary(
        {
          manifest: data.manifest,
          slots: data.slots,
          publicSummary: data.publicSummary,
          archiveSha256: data.archiveSha256,
          installedAt,
        },
        'memory',
      );
    },

    async listMods(): Promise<InstalledModSummary[]> {
      return Array.from(mods.values())
        .map(({ data, installedAt }) =>
          toSummary(
            {
              manifest: data.manifest,
              slots: data.slots,
              publicSummary: data.publicSummary,
              archiveSha256: data.archiveSha256,
              installedAt,
            },
            'memory',
          ),
        )
        .sort((a, b) => a.gameId.localeCompare(b.gameId));
    },

    async getModFile(gameId: string, relPath: string): Promise<Uint8Array | null> {
      if (!isSafeTgmFilePath(relPath)) {
        throw new TgmValidationError('PATH_TRAVERSAL', `Unsafe mod file path "${relPath}"`);
      }
      const entry = mods.get(gameId);
      if (!entry || !Object.hasOwn(entry.data.files, relPath)) return null;
      const src = entry.data.files[relPath]!;
      const copy = new Uint8Array(src.byteLength);
      copy.set(src);
      return copy;
    },

    async deleteMod(gameId: string): Promise<void> {
      mods.delete(gameId);
    },
  };
}
