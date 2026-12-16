import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { RenderMode } from './schema.js';
import { decodeAndVerifyTgpPack, type TgpImageAsset, type TgpPackData } from './tgp.js';

export interface StoredPackSummary {
  packId: string;
  gameId: string;
  schemaVersion: number;
  name: string;
  version: string;
  defaultRenderMode: RenderMode;
  slotCount: number;
  importedAt: string;
  active: boolean;
}

export interface ImportPackOptions {
  activate?: boolean;
}

export interface PackStorage {
  importPack(
    bytes: Uint8Array,
    expectedGameId: string,
    expectedSchemaVersion: number,
    options?: ImportPackOptions,
  ): Promise<StoredPackSummary>;
  listPacks(gameId: string): Promise<StoredPackSummary[]>;
  getActivePack(gameId: string): Promise<TgpPackData | null>;
  getActivePackId(gameId: string): Promise<string | null>;
  setActivePack(gameId: string, packId: string | null): Promise<void>;
  deletePack(gameId: string, packId: string): Promise<void>;
}

interface StoredPackRecord {
  gameId: string;
  packId: string;
  schemaVersion: number;
  name: string;
  version: string;
  defaultRenderMode: RenderMode;
  slotCount: number;
  importedAt: string;
  pack: TgpPackData;
}

interface ActivePackRecord {
  gameId: string;
  packId: string;
}

interface AssetKitDbSchema extends DBSchema {
  packs: {
    key: [string, string];
    value: StoredPackRecord;
    indexes: { 'by-gameId': string };
  };
  activePacks: {
    key: string;
    value: ActivePackRecord;
  };
}

function clonePackData(pack: TgpPackData): TgpPackData {
  const images: Record<string, TgpImageAsset> = {};
  for (const [slotId, asset] of Object.entries(pack.images)) {
    const bytesCopy = new Uint8Array(asset.bytes.byteLength);
    bytesCopy.set(asset.bytes);
    images[slotId] = {
      ...asset,
      bytes: bytesCopy,
      ...(asset.cropMeta ? { cropMeta: { ...asset.cropMeta } } : {}),
    };
  }
  return {
    manifest: structuredClone(pack.manifest),
    strings: { ...pack.strings },
    images,
  };
}

function toRecord(pack: TgpPackData, importedAt: string): StoredPackRecord {
  return {
    gameId: pack.manifest.gameId,
    packId: pack.manifest.packId,
    schemaVersion: pack.manifest.schemaVersion,
    name: pack.manifest.name,
    version: pack.manifest.version,
    defaultRenderMode: pack.manifest.defaultRenderMode,
    slotCount: Object.keys(pack.manifest.slotMappings).length,
    importedAt,
    pack: clonePackData(pack),
  };
}

function toSummary(record: StoredPackRecord, activePackId: string | null): StoredPackSummary {
  return {
    packId: record.packId,
    gameId: record.gameId,
    schemaVersion: record.schemaVersion,
    name: record.name,
    version: record.version,
    defaultRenderMode: record.defaultRenderMode,
    slotCount: record.slotCount,
    importedAt: record.importedAt,
    active: activePackId === record.packId,
  };
}

/**
 * In-memory PackStorage adapter for deterministic tests and non-browser environments.
 */
export function createMemoryPackStorage(): PackStorage {
  const games = new Map<string, Map<string, StoredPackRecord>>();
  const activeByGame = new Map<string, string>();

  function ensureGameMap(gameId: string): Map<string, StoredPackRecord> {
    let map = games.get(gameId);
    if (!map) {
      map = new Map<string, StoredPackRecord>();
      games.set(gameId, map);
    }
    return map;
  }

  return {
    async importPack(bytes, expectedGameId, expectedSchemaVersion, options) {
      // Full decode + SHA-256 verification completes before mutating any state.
      const verified = await decodeAndVerifyTgpPack(bytes, expectedGameId, expectedSchemaVersion);
      const record = toRecord(verified, new Date().toISOString());
      const gameMap = ensureGameMap(expectedGameId);
      gameMap.set(record.packId, record);

      if (options?.activate) {
        activeByGame.set(expectedGameId, record.packId);
      }

      const activeId = activeByGame.get(expectedGameId) ?? null;
      return toSummary(record, activeId);
    },

    async listPacks(gameId) {
      const gameMap = games.get(gameId);
      if (!gameMap) return [];
      const activeId = activeByGame.get(gameId) ?? null;
      return Array.from(gameMap.values()).map((record) => toSummary(record, activeId));
    },

    async getActivePackId(gameId) {
      const activeId = activeByGame.get(gameId) ?? null;
      if (!activeId) return null;
      return games.get(gameId)?.has(activeId) ? activeId : null;
    },

    async getActivePack(gameId) {
      const activeId = activeByGame.get(gameId);
      if (!activeId) return null;
      const record = games.get(gameId)?.get(activeId);
      return record ? clonePackData(record.pack) : null;
    },

    async setActivePack(gameId, packId) {
      if (packId === null) {
        activeByGame.delete(gameId);
        return;
      }
      const exists = games.get(gameId)?.has(packId) ?? false;
      if (!exists) {
        throw new Error(`Pack "${packId}" not found for game "${gameId}"`);
      }
      activeByGame.set(gameId, packId);
    },

    async deletePack(gameId, packId) {
      games.get(gameId)?.delete(packId);
      if (activeByGame.get(gameId) === packId) {
        activeByGame.delete(gameId);
      }
    },
  };
}

/**
 * Browser IndexedDB PackStorage adapter namespaced by gameId.
 */
export function createIdbPackStorage(dbName = 'factory-asset-packs'): PackStorage {
  let dbPromise: Promise<IDBPDatabase<AssetKitDbSchema>> | null = null;

  function getDb(): Promise<IDBPDatabase<AssetKitDbSchema>> {
    if (typeof globalThis.indexedDB === 'undefined') {
      return Promise.reject(new Error('IndexedDB is not available in this runtime'));
    }
    if (!dbPromise) {
      dbPromise = openDB<AssetKitDbSchema>(dbName, 1, {
        upgrade(db) {
          if (!db.objectStoreNames.contains('packs')) {
            const packStore = db.createObjectStore('packs', { keyPath: ['gameId', 'packId'] });
            packStore.createIndex('by-gameId', 'gameId');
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

  return {
    async importPack(bytes, expectedGameId, expectedSchemaVersion, options) {
      // Full decode + SHA-256 verification completes before opening a write transaction.
      const verified = await decodeAndVerifyTgpPack(bytes, expectedGameId, expectedSchemaVersion);
      const record = toRecord(verified, new Date().toISOString());
      const db = await getDb();

      const tx = db.transaction(['packs', 'activePacks'], 'readwrite');
      const packsStore = tx.objectStore('packs');
      const activeStore = tx.objectStore('activePacks');

      await packsStore.put(record);
      if (options?.activate) {
        await activeStore.put({ gameId: expectedGameId, packId: record.packId });
      }
      const activeRecord = await activeStore.get(expectedGameId);
      await tx.done;

      return toSummary(record, activeRecord?.packId ?? null);
    },

    async listPacks(gameId) {
      const db = await getDb();
      const tx = db.transaction(['packs', 'activePacks'], 'readonly');
      const [records, activeRecord] = await Promise.all([
        tx.objectStore('packs').index('by-gameId').getAll(gameId),
        tx.objectStore('activePacks').get(gameId),
      ]);
      await tx.done;
      const activeId = activeRecord?.packId ?? null;
      return records.map((record) => toSummary(record, activeId));
    },

    async getActivePackId(gameId) {
      const db = await getDb();
      const tx = db.transaction(['packs', 'activePacks'], 'readonly');
      const activeRecord = await tx.objectStore('activePacks').get(gameId);
      if (!activeRecord) {
        await tx.done;
        return null;
      }
      const existing = await tx.objectStore('packs').get([gameId, activeRecord.packId]);
      await tx.done;
      return existing ? activeRecord.packId : null;
    },

    async getActivePack(gameId) {
      const db = await getDb();
      const tx = db.transaction(['packs', 'activePacks'], 'readonly');
      const activeRecord = await tx.objectStore('activePacks').get(gameId);
      if (!activeRecord) {
        await tx.done;
        return null;
      }
      const record = await tx.objectStore('packs').get([gameId, activeRecord.packId]);
      await tx.done;
      return record ? clonePackData(record.pack) : null;
    },

    async setActivePack(gameId, packId) {
      const db = await getDb();
      const tx = db.transaction(['packs', 'activePacks'], 'readwrite');
      const packsStore = tx.objectStore('packs');
      const activeStore = tx.objectStore('activePacks');

      if (packId === null) {
        await activeStore.delete(gameId);
        await tx.done;
        return;
      }

      const existing = await packsStore.get([gameId, packId]);
      if (!existing) {
        await tx.done;
        throw new Error(`Pack "${packId}" not found for game "${gameId}"`);
      }

      await activeStore.put({ gameId, packId });
      await tx.done;
    },

    async deletePack(gameId, packId) {
      const db = await getDb();
      const tx = db.transaction(['packs', 'activePacks'], 'readwrite');
      await tx.objectStore('packs').delete([gameId, packId]);
      const activeRecord = await tx.objectStore('activePacks').get(gameId);
      if (activeRecord?.packId === packId) {
        await tx.objectStore('activePacks').delete(gameId);
      }
      await tx.done;
    },
  };
}
