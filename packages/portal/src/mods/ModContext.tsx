import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  OpfsStorageUnsupportedError,
  TgmValidationError,
  createOpfsModStorage,
  decodeAndVerifyTgmMod,
  type InstalledModSummary,
  type ModStorage,
} from '@factory/asset-kit';
import { useAuth } from '../AuthContext.js';
import type { PortalGameEntry } from '../game-registry.js';
import { translateModError } from '../locales/zh-CN.js';
import { isLoopbackHostname } from '../storage-mode.js';
import {
  createModDynamicRuntimeCache,
  modSummaryToPortalGameEntry,
  type DynamicModuleImporter,
} from './mod-loader.js';

export type PortalModMode = 'server-loopback' | 'opfs-public' | 'custom';

export interface ModImportOutcome {
  mod: InstalledModSummary;
  upgraded: boolean;
}

export interface ModContextValue {
  mergedGames: readonly PortalGameEntry[];
  serverMods: readonly InstalledModSummary[];
  localMods: readonly InstalledModSummary[];
  loading: boolean;
  modMode: PortalModMode;
  modsDir: string | null;
  canManageServerMods: boolean;
  importMod: (file: File) => Promise<ModImportOutcome>;
  uninstallMod: (gameId: string) => Promise<void>;
  rescanMods: () => Promise<InstalledModSummary[]>;
  refreshMods: () => Promise<void>;
}

const DEFAULT_MOD_CONTEXT: ModContextValue = {
  mergedGames: [],
  serverMods: [],
  localMods: [],
  loading: false,
  modMode: 'server-loopback',
  modsDir: null,
  canManageServerMods: false,
  importMod: async () => {
    throw new Error(translateModError('UNKNOWN'));
  },
  uninstallMod: async () => {},
  rescanMods: async () => [],
  refreshMods: async () => {},
};

const ModContext = createContext<ModContextValue>(DEFAULT_MOD_CONTEXT);

function getFetch(customFetch?: typeof fetch): typeof fetch | null {
  if (customFetch) return customFetch;
  if (typeof globalThis.fetch === 'function') {
    return globalThis.fetch.bind(globalThis);
  }
  return null;
}

async function readFileBytes(file: File): Promise<Uint8Array> {
  if (typeof file.arrayBuffer === 'function') {
    return new Uint8Array(await file.arrayBuffer());
  }
  return new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('无法读取所选 Mod 文件'));
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) {
        resolve(new Uint8Array(reader.result));
      } else {
        reject(new Error('无法读取所选 Mod 文件'));
      }
    };
    reader.readAsArrayBuffer(file);
  });
}

function copyForUpload(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength));
  copy.set(bytes);
  return copy;
}

async function parseServerModError(response: Response): Promise<Error> {
  const raw = await response.text().catch(() => '');
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as { code?: unknown; message?: unknown };
      if (typeof parsed.code === 'string') {
        const detail = typeof parsed.message === 'string' ? parsed.message : undefined;
        return new Error(translateModError(parsed.code, detail));
      }
    } catch {
      // Ignore malformed JSON.
    }
  }
  return new Error(translateModError('HTTP_ERROR', `HTTP ${response.status}`));
}

function buildModEntrySignature(mod: InstalledModSummary): string {
  return [
    mod.source,
    mod.archiveSha256,
    mod.version,
    mod.onlineCapable ? '1' : '0',
    mod.hasApp ? '1' : '0',
    mod.hasPrototype ? '1' : '0',
    mod.hasPreview ? '1' : '0',
    mod.title,
    mod.subtitle,
  ].join('|');
}

export interface ModProviderProps {
  builtInGames: readonly PortalGameEntry[];
  children: React.ReactNode;
  fetchImpl?: typeof fetch;
  hostname?: string;
  modStorage?: ModStorage;
  importModModule?: DynamicModuleImporter;
}

export const ModProvider: React.FC<ModProviderProps> = ({
  builtInGames,
  children,
  fetchImpl,
  hostname,
  modStorage: injectedModStorage,
  importModModule,
}) => {
  const { user } = useAuth();
  const isLoopback = isLoopbackHostname(hostname);
  const modMode: PortalModMode = injectedModStorage
    ? 'custom'
    : isLoopback
      ? 'server-loopback'
      : 'opfs-public';

  const localModStorage = useMemo<ModStorage | null>(() => {
    if (injectedModStorage) return injectedModStorage;
    if (modMode === 'opfs-public') {
      return createOpfsModStorage();
    }
    return null;
  }, [injectedModStorage, modMode]);

  const runtimeCache = useMemo(
    () =>
      createModDynamicRuntimeCache({
        modStorage: localModStorage,
        importModule: importModModule,
      }),
    [localModStorage, importModModule],
  );

  useEffect(() => {
    return () => {
      runtimeCache.disposeAll();
    };
  }, [runtimeCache]);

  const [serverMods, setServerMods] = useState<InstalledModSummary[]>([]);
  const [localMods, setLocalMods] = useState<InstalledModSummary[]>([]);
  const [modsDir, setModsDir] = useState<string | null>(null);
  const [canManageServerMods, setCanManageServerMods] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(true);

  const builtInIdsRef = useRef<Set<string>>(new Set());
  builtInIdsRef.current = new Set(builtInGames.map((g) => g.gameId));
  const serverModsRef = useRef(serverMods);
  serverModsRef.current = serverMods;
  const localModsRef = useRef(localMods);
  localModsRef.current = localMods;
  const refreshSeqRef = useRef<number>(0);
  const entryCacheRef = useRef<
    Map<string, { sig: string; cache: typeof runtimeCache; entry: PortalGameEntry }>
  >(new Map());

  const evictChangedMods = useCallback(
    (prevList: readonly InstalledModSummary[], nextList: readonly InstalledModSummary[]) => {
      const nextById = new Map(nextList.map((m) => [m.gameId, m.archiveSha256]));
      for (const prev of prevList) {
        const nextSha = nextById.get(prev.gameId);
        if (!nextSha || nextSha !== prev.archiveSha256) {
          runtimeCache.evictGame(prev.gameId);
        }
      }
    },
    [runtimeCache],
  );

  const refreshMods = useCallback(async (): Promise<void> => {
    const seq = ++refreshSeqRef.current;
    setLoading(true);
    try {
      let nextServerMods: InstalledModSummary[] = [];
      let nextModsDir: string | null = null;
      let nextCanManage = false;

      const fetchFn = getFetch(fetchImpl);
      if (fetchFn && modMode !== 'custom') {
        try {
          const res = await fetchFn('/api/mods', { method: 'GET', credentials: 'same-origin' });
          if (res.ok) {
            const data = (await res.json()) as {
              mods?: InstalledModSummary[];
              modsDir?: string | null;
              canManageMods?: boolean;
            };
            nextServerMods = Array.isArray(data.mods) ? data.mods : [];
            nextModsDir = typeof data.modsDir === 'string' ? data.modsDir : null;
            nextCanManage = Boolean(data.canManageMods);
          }
        } catch {
          // Static-only public hosts or unmocked tests cleanly default to empty server mods.
        }
      }

      let nextLocalMods: InstalledModSummary[] = [];
      if (localModStorage) {
        try {
          nextLocalMods = await localModStorage.listMods();
        } catch {
          nextLocalMods = [];
        }
      }

      if (seq !== refreshSeqRef.current) return;
      evictChangedMods(serverModsRef.current, nextServerMods);
      evictChangedMods(localModsRef.current, nextLocalMods);
      setServerMods(nextServerMods);
      setModsDir(nextModsDir);
      setCanManageServerMods(nextCanManage);
      setLocalMods(nextLocalMods);
    } finally {
      if (seq === refreshSeqRef.current) {
        setLoading(false);
      }
    }
  }, [evictChangedMods, fetchImpl, localModStorage, modMode]);

  useEffect(() => {
    void refreshMods();
  }, [refreshMods, user?.id, user?.localModsDir]);

  const importMod = useCallback(
    async (file: File): Promise<ModImportOutcome> => {
      const bytes = await readFileBytes(file);
      let verified;
      try {
        verified = await decodeAndVerifyTgmMod(bytes);
      } catch (err) {
        if (err instanceof TgmValidationError) {
          throw new Error(translateModError(err.code, err.message));
        }
        throw err;
      }

      if (builtInIdsRef.current.has(verified.manifest.gameId)) {
        throw new Error(translateModError('BUILTIN_GAME_CONFLICT'));
      }

      if (modMode === 'server-loopback') {
        const fetchFn = getFetch(fetchImpl);
        if (!fetchFn) {
          throw new Error(translateModError('HTTP_ERROR'));
        }
        const res = await fetchFn('/api/mods/import', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: copyForUpload(bytes),
        });
        if (!res.ok) {
          throw await parseServerModError(res);
        }
        const data = (await res.json()) as { mod: InstalledModSummary; upgraded: boolean };
        runtimeCache.evictGame(data.mod.gameId);
        await refreshMods();
        return { mod: data.mod, upgraded: Boolean(data.upgraded) };
      }

      // P2-12: Prevent local OPFS import from being silently shadowed by a server-preinstalled mod.
      if (serverModsRef.current.some((m) => m.gameId === verified.manifest.gameId)) {
        throw new Error(translateModError('SERVER_MOD_CONFLICT'));
      }

      if (!localModStorage) {
        throw new Error(translateModError('UNKNOWN'));
      }
      try {
        const existed = localModsRef.current.some((m) => m.gameId === verified.manifest.gameId);
        const summary = await localModStorage.importMod(bytes);
        runtimeCache.evictGame(summary.gameId);
        await refreshMods();
        return { mod: summary, upgraded: existed };
      } catch (err) {
        if (err instanceof OpfsStorageUnsupportedError) {
          throw err;
        }
        if (err instanceof TgmValidationError) {
          throw new Error(translateModError(err.code, err.message));
        }
        throw err;
      }
    },
    [fetchImpl, localModStorage, modMode, refreshMods, runtimeCache],
  );

  const uninstallMod = useCallback(
    async (gameId: string): Promise<void> => {
      if (builtInIdsRef.current.has(gameId)) {
        throw new Error(translateModError('BUILTIN_GAME_CONFLICT'));
      }

      if (modMode === 'server-loopback') {
        const fetchFn = getFetch(fetchImpl);
        if (!fetchFn) {
          throw new Error(translateModError('HTTP_ERROR'));
        }
        const res = await fetchFn(`/api/mods/${encodeURIComponent(gameId)}`, {
          method: 'DELETE',
          credentials: 'same-origin',
        });
        if (!res.ok) {
          throw await parseServerModError(res);
        }
        runtimeCache.evictGame(gameId);
        await refreshMods();
        return;
      }

      if (localModStorage) {
        await localModStorage.deleteMod(gameId);
        runtimeCache.evictGame(gameId);
        await refreshMods();
      }
    },
    [fetchImpl, localModStorage, modMode, refreshMods, runtimeCache],
  );

  const rescanMods = useCallback(async (): Promise<InstalledModSummary[]> => {
    if (modMode !== 'server-loopback') {
      await refreshMods();
      return localModsRef.current;
    }
    const seq = ++refreshSeqRef.current;
    try {
      const fetchFn = getFetch(fetchImpl);
      if (!fetchFn) {
        throw new Error(translateModError('HTTP_ERROR'));
      }
      const res = await fetchFn('/api/mods/rescan', {
        method: 'POST',
        credentials: 'same-origin',
      });
      if (!res.ok) {
        throw await parseServerModError(res);
      }
      const data = (await res.json()) as { mods: InstalledModSummary[]; modsDir: string | null };
      const nextMods = Array.isArray(data.mods) ? data.mods : [];
      if (seq === refreshSeqRef.current) {
        evictChangedMods(serverModsRef.current, nextMods);
        setServerMods(nextMods);
        setModsDir(typeof data.modsDir === 'string' ? data.modsDir : null);
      }
      return nextMods;
    } finally {
      if (seq === refreshSeqRef.current) {
        setLoading(false);
      }
    }
  }, [evictChangedMods, fetchImpl, modMode, refreshMods]);

  const mergedGames = useMemo<readonly PortalGameEntry[]>(() => {
    const seen = new Set<string>(builtInGames.map((g) => g.gameId));
    const result: PortalGameEntry[] = [...builtInGames];
    const activeIds = new Set<string>();

    const appendMod = (mod: InstalledModSummary): void => {
      if (seen.has(mod.gameId)) return;
      seen.add(mod.gameId);
      activeIds.add(mod.gameId);
      const sig = buildModEntrySignature(mod);
      const cached = entryCacheRef.current.get(mod.gameId);
      if (cached && cached.sig === sig && cached.cache === runtimeCache) {
        result.push(cached.entry);
        return;
      }
      const entry = modSummaryToPortalGameEntry(mod, runtimeCache);
      entryCacheRef.current.set(mod.gameId, { sig, cache: runtimeCache, entry });
      result.push(entry);
    };

    for (const mod of serverMods) appendMod(mod);
    for (const mod of localMods) appendMod(mod);

    for (const cachedId of Array.from(entryCacheRef.current.keys())) {
      if (!activeIds.has(cachedId)) {
        entryCacheRef.current.delete(cachedId);
      }
    }
    return result;
  }, [builtInGames, serverMods, localMods, runtimeCache]);

  const value = useMemo<ModContextValue>(
    () => ({
      mergedGames,
      serverMods,
      localMods,
      loading,
      modMode,
      modsDir,
      canManageServerMods,
      importMod,
      uninstallMod,
      rescanMods,
      refreshMods,
    }),
    [
      mergedGames,
      serverMods,
      localMods,
      loading,
      modMode,
      modsDir,
      canManageServerMods,
      importMod,
      uninstallMod,
      rescanMods,
      refreshMods,
    ],
  );

  return <ModContext.Provider value={value}>{children}</ModContext.Provider>;
};

export function useMods(): ModContextValue {
  return useContext(ModContext);
}
