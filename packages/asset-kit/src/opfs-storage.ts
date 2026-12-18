import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import {
  OpfsStorageUnsupportedError,
  assertSafeOpfsSegment,
  defaultGetOpfsRootDirectory,
  defaultPersistOpfsStorage,
  generateRevisionId,
  getOptionalOpfsDirectory,
  isOpfsStorageSupported,
  metaRecordToSummary,
  readVerifiedSlotFromOpfsDir,
  slotFileNameForAsset,
  writeSlotFileToOpfsDir,
  type OpfsDirectoryLike,
  type OpfsFileHandleLike,
  type OpfsWritableLike,
  type StoredPackMetaRecord,
} from './opfs-helpers.js';
import type { PackStorage, StoredPackMetadata } from './storage.js';
import {
  TgpValidationError,
  decodeAndVerifyTgpPack,
  type TgpPackData,
  type TgpSlotAsset,
} from './tgp.js';

export {
  OpfsStorageUnsupportedError,
  isOpfsStorageSupported,
  type OpfsDirectoryLike,
  type OpfsFileHandleLike,
  type OpfsWritableLike,
};

export interface OpfsPackStorageOptions {
  dbName?: string;
  getRootDirectory?: () => Promise<OpfsDirectoryLike>;
  persistStorage?: () => Promise<boolean>;
}

interface ActivePackRecord {
  gameId: string;
  packId: string;
}

interface OpfsMetaDbSchema extends DBSchema {
  packMetas: {
    key: [string, string];
    value: StoredPackMetaRecord;
    indexes: { 'by-gameId': string };
  };
  activePacks: {
    key: string;
    value: ActivePackRecord;
  };
}

const OPFS_ROOT_SEGMENT = 'tgp-packs';

/**
 * Modern browser PackStorage backed by OPFS (large slot binaries in immutable revision
 * directories) + IndexedDB (lightweight metadata index only; zero binaries in IDB).
 */
export function createOpfsPackStorage(options?: OpfsPackStorageOptions): PackStorage {
  const dbName = options?.dbName ?? 'factory-asset-packs-v2';
  const getRootDirectory = options?.getRootDirectory ?? defaultGetOpfsRootDirectory;
  const persistStorage = options?.persistStorage ?? defaultPersistOpfsStorage;
  let dbPromise: Promise<IDBPDatabase<OpfsMetaDbSchema>> | null = null;
  let persistenceRequested = false;
  const packWriteQueues = new Map<string, Promise<unknown>>();

  function serializePackWrite<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = packWriteQueues.get(key) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(fn);
    const tracked = next.catch(() => undefined).finally(() => {
      if (packWriteQueues.get(key) === tracked) {
        packWriteQueues.delete(key);
      }
    });
    packWriteQueues.set(key, tracked);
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

  function getDb(): Promise<IDBPDatabase<OpfsMetaDbSchema>> {
    ensureSupported();
    if (!dbPromise) {
      dbPromise = openDB<OpfsMetaDbSchema>(dbName, 1, {
        upgrade(db) {
          if (!db.objectStoreNames.contains('packMetas')) {
            const store = db.createObjectStore('packMetas', { keyPath: ['gameId', 'packId'] });
            store.createIndex('by-gameId', 'gameId');
          }
          if (!db.objectStoreNames.contains('activePacks')) {
            db.createObjectStore('activePacks', { keyPath: 'gameId' });
          }
        },
      }).catch((err) => {
        dbPromise = null;
        throw err;
      });
    }
    return dbPromise;
  }

  async function resolveRevisionDir(meta: StoredPackMetaRecord): Promise<OpfsDirectoryLike | null> {
    assertSafeOpfsSegment(meta.gameId, 'gameId');
    assertSafeOpfsSegment(meta.packId, 'packId');
    const root = await getRootDirectory();
    const packsRoot = await getOptionalOpfsDirectory(root, OPFS_ROOT_SEGMENT);
    if (!packsRoot) return null;
    const gameDir = await getOptionalOpfsDirectory(packsRoot, meta.gameId);
    if (!gameDir) return null;
    const packDir = await getOptionalOpfsDirectory(gameDir, meta.packId);
    if (!packDir) return null;
    return getOptionalOpfsDirectory(packDir, meta.opfsRevision);
  }

  return {
    kind: 'opfs',

    async importPack(bytes, expectedGameId, expectedSchemaVersion, importOptions) {
      ensureSupported();
      assertSafeOpfsSegment(expectedGameId, 'gameId');
      const verified = await decodeAndVerifyTgpPack(bytes, expectedGameId, expectedSchemaVersion);
      assertSafeOpfsSegment(verified.manifest.packId, 'packId');

      return serializePackWrite(`${expectedGameId}:${verified.manifest.packId}`, async () => {
        if (!persistenceRequested) {
          persistenceRequested = true;
          await persistStorage().catch(() => false);
        }

        const db = await getDb();
        const existing = await db.get('packMetas', [expectedGameId, verified.manifest.packId]);
        const revision = generateRevisionId();

        const root = await getRootDirectory();
        const packsRoot = await root.getDirectoryHandle(OPFS_ROOT_SEGMENT, { create: true });
        const gameDir = await packsRoot.getDirectoryHandle(expectedGameId, { create: true });
        const packDir = await gameDir.getDirectoryHandle(verified.manifest.packId, {
          create: true,
        });
        const revDir = await packDir.getDirectoryHandle(revision, { create: true });

        try {
          for (const [slotId, asset] of Object.entries(verified.images)) {
            const fileName = slotFileNameForAsset(slotId, asset.path);
            await writeSlotFileToOpfsDir(revDir, fileName, asset.bytes);
          }

          const metaRecord: StoredPackMetaRecord = {
            gameId: verified.manifest.gameId,
            packId: verified.manifest.packId,
            schemaVersion: verified.manifest.schemaVersion,
            name: verified.manifest.name,
            version: verified.manifest.version,
            defaultRenderMode: verified.manifest.defaultRenderMode,
            slotCount: Object.keys(verified.manifest.slotMappings).length,
            importedAt: new Date().toISOString(),
            opfsRevision: revision,
            manifest: structuredClone(verified.manifest),
            strings: { ...verified.strings },
          };

          const tx = db.transaction(['packMetas', 'activePacks'], 'readwrite');
          await tx.objectStore('packMetas').put(metaRecord);
          if (importOptions?.activate) {
            await tx
              .objectStore('activePacks')
              .put({ gameId: expectedGameId, packId: metaRecord.packId });
          }
          const activeRecord = await tx.objectStore('activePacks').get(expectedGameId);
          await tx.done;

          if (existing && existing.opfsRevision !== revision) {
            await packDir.removeEntry(existing.opfsRevision, { recursive: true }).catch(() => {});
          }

          return metaRecordToSummary(metaRecord, activeRecord?.packId ?? null);
        } catch (err) {
          await packDir.removeEntry(revision, { recursive: true }).catch(() => {});
          throw err;
        }
      });
    },

    async listPacks(gameId) {
      const db = await getDb();
      const tx = db.transaction(['packMetas', 'activePacks'], 'readonly');
      const [records, activeRecord] = await Promise.all([
        tx.objectStore('packMetas').index('by-gameId').getAll(gameId),
        tx.objectStore('activePacks').get(gameId),
      ]);
      await tx.done;
      const activeId = activeRecord?.packId ?? null;
      return records
        .map((record) => metaRecordToSummary(record, activeId))
        .sort((a, b) => a.packId.localeCompare(b.packId));
    },

    async getActivePackId(gameId) {
      const db = await getDb();
      const tx = db.transaction(['packMetas', 'activePacks'], 'readonly');
      const activeRecord = await tx.objectStore('activePacks').get(gameId);
      if (!activeRecord) {
        await tx.done;
        return null;
      }
      const existing = await tx.objectStore('packMetas').get([gameId, activeRecord.packId]);
      await tx.done;
      return existing ? activeRecord.packId : null;
    },

    async getActivePackMeta(gameId): Promise<StoredPackMetadata | null> {
      const db = await getDb();
      const tx = db.transaction(['packMetas', 'activePacks'], 'readonly');
      const activeRecord = await tx.objectStore('activePacks').get(gameId);
      if (!activeRecord) {
        await tx.done;
        return null;
      }
      const record = await tx.objectStore('packMetas').get([gameId, activeRecord.packId]);
      await tx.done;
      if (!record) return null;
      return {
        packId: record.packId,
        gameId: record.gameId,
        schemaVersion: record.schemaVersion,
        manifest: structuredClone(record.manifest),
        strings: { ...record.strings },
      };
    },

    async getSlotAsset(gameId, packId, slotId): Promise<TgpSlotAsset | null> {
      assertSafeOpfsSegment(gameId, 'gameId');
      assertSafeOpfsSegment(packId, 'packId');
      assertSafeOpfsSegment(slotId, 'slotId');
      const db = await getDb();
      const record = await db.get('packMetas', [gameId, packId]);
      if (!record || !Object.hasOwn(record.manifest.slotMappings, slotId)) {
        return null;
      }
      const revDir = await resolveRevisionDir(record);
      if (!revDir) {
        throw new TgpValidationError(
          'MISSING_IMAGE',
          `Stored OPFS directory missing for pack "${packId}"`,
        );
      }
      return readVerifiedSlotFromOpfsDir(revDir, record, slotId);
    },

    async getActivePack(gameId): Promise<TgpPackData | null> {
      assertSafeOpfsSegment(gameId, 'gameId');
      const db = await getDb();
      const tx = db.transaction(['packMetas', 'activePacks'], 'readonly');
      const activeRecord = await tx.objectStore('activePacks').get(gameId);
      if (!activeRecord) {
        await tx.done;
        return null;
      }
      const record = await tx.objectStore('packMetas').get([gameId, activeRecord.packId]);
      await tx.done;
      if (!record) return null;

      const slotIds = Object.keys(record.manifest.slotMappings);
      const images: Record<string, TgpSlotAsset> = {};
      if (slotIds.length > 0) {
        const revDir = await resolveRevisionDir(record);
        if (!revDir) {
          throw new TgpValidationError(
            'MISSING_IMAGE',
            `Stored OPFS directory missing for active pack "${record.packId}"`,
          );
        }
        await Promise.all(
          slotIds.map(async (slotId) => {
            const asset = await readVerifiedSlotFromOpfsDir(revDir, record, slotId);
            if (asset) images[slotId] = asset;
          }),
        );
      }

      return {
        manifest: structuredClone(record.manifest),
        strings: { ...record.strings },
        images,
      };
    },

    async setActivePack(gameId, packId) {
      const db = await getDb();
      const tx = db.transaction(['packMetas', 'activePacks'], 'readwrite');
      if (packId === null) {
        await tx.objectStore('activePacks').delete(gameId);
        await tx.done;
        return;
      }
      const existing = await tx.objectStore('packMetas').get([gameId, packId]);
      if (!existing) {
        await tx.done;
        throw new Error(`Pack "${packId}" not found for game "${gameId}"`);
      }
      await tx.objectStore('activePacks').put({ gameId, packId });
      await tx.done;
    },

    async deletePack(gameId, packId) {
      assertSafeOpfsSegment(gameId, 'gameId');
      assertSafeOpfsSegment(packId, 'packId');
      return serializePackWrite(`${gameId}:${packId}`, async () => {
        const db = await getDb();
        const tx = db.transaction(['packMetas', 'activePacks'], 'readwrite');
        await tx.objectStore('packMetas').delete([gameId, packId]);
        const activeRecord = await tx.objectStore('activePacks').get(gameId);
        if (activeRecord?.packId === packId) {
          await tx.objectStore('activePacks').delete(gameId);
        }
        await tx.done;

        try {
          const root = await getRootDirectory();
          const packsRoot = await getOptionalOpfsDirectory(root, OPFS_ROOT_SEGMENT);
          const gameDir = packsRoot ? await getOptionalOpfsDirectory(packsRoot, gameId) : null;
          if (gameDir) {
            await gameDir.removeEntry(packId, { recursive: true }).catch(() => {});
          }
        } catch {
          // Best-effort OPFS cleanup if directory was already absent.
        }
      });
    },
  };
}
