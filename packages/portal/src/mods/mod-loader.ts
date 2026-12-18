import type {
  GameHostContext,
  InstalledModSummary,
  ModStorage,
  MountedHandle,
  PrototypeHostContext,
  SlotPreviewContext,
} from '@factory/asset-kit';
import type { PortalGameEntry } from '../game-registry.js';
import { portalI18n } from '../locales/zh-CN.js';

export type DynamicModuleImporter = (moduleUrl: string) => Promise<unknown>;

export interface ModDynamicRuntimeCache {
  loadModule(
    mod: InstalledModSummary,
    entryKey: 'app' | 'prototype' | 'preview',
  ): Promise<Record<string, unknown>>;
  evictGame(gameId: string): void;
  disposeAll(): void;
}

export interface ModRuntimeCacheOptions {
  modStorage?: ModStorage | null;
  importModule?: DynamicModuleImporter;
  apiBaseUrl?: string;
}

const ENTRY_ROUTE_NAMES: Readonly<Record<'app' | 'prototype' | 'preview', string>> = {
  app: 'app.mjs',
  prototype: 'prototype.mjs',
  preview: 'preview.mjs',
};

const defaultImportModule: DynamicModuleImporter = (url) =>
  import(/* @vite-ignore */ url) as Promise<unknown>;

function copyToArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength));
  copy.set(bytes);
  return copy.buffer;
}

/**
 * Caches dynamically imported ESM Mod client modules keyed by `(gameId, archiveSha256, entryKey)`
 * and safely tracks/revokes OPFS Blob URLs on load failure, eviction, upgrade, or disposal.
 */
export function createModDynamicRuntimeCache(
  options?: ModRuntimeCacheOptions,
): ModDynamicRuntimeCache {
  const importFn = options?.importModule ?? defaultImportModule;
  const apiBase = (options?.apiBaseUrl ?? '').replace(/\/+$/, '');
  const moduleCache = new Map<string, Promise<Record<string, unknown>>>();
  const blobUrlsByGame = new Map<string, Set<string>>();
  const gameGenerations = new Map<string, number>();
  let disposed = false;

  function getGen(gameId: string): number {
    return gameGenerations.get(gameId) ?? 0;
  }

  function bumpGen(gameId: string): void {
    gameGenerations.set(gameId, getGen(gameId) + 1);
  }

  function recordBlobUrl(gameId: string, url: string): void {
    let set = blobUrlsByGame.get(gameId);
    if (!set) {
      set = new Set();
      blobUrlsByGame.set(gameId, set);
    }
    set.add(url);
  }

  function revokeSingleBlob(gameId: string, url: string): void {
    const urls = blobUrlsByGame.get(gameId);
    if (urls) {
      urls.delete(url);
      if (urls.size === 0) blobUrlsByGame.delete(gameId);
    }
    if (typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(url);
    }
  }

  function revokeGameBlobs(gameId: string): void {
    const urls = blobUrlsByGame.get(gameId);
    if (!urls) return;
    for (const url of urls) {
      if (typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(url);
      }
    }
    blobUrlsByGame.delete(gameId);
  }

  return {
    loadModule(mod, entryKey): Promise<Record<string, unknown>> {
      if (disposed) {
        return Promise.reject(new Error('动态模块缓存已释放，无法加载 Mod'));
      }
      const cacheKey = `${mod.gameId}:${mod.archiveSha256}:${entryKey}`;
      const existing = moduleCache.get(cacheKey);
      if (existing) return existing;

      const genAtStart = getGen(mod.gameId);
      const promise = (async () => {
        let moduleUrl: string;
        let createdBlobUrl: string | null = null;

        if (mod.source === 'server') {
          const routeName = ENTRY_ROUTE_NAMES[entryKey];
          moduleUrl = `${apiBase}/api/mods/${encodeURIComponent(mod.gameId)}/client/${routeName}?v=${encodeURIComponent(mod.archiveSha256)}`;
        } else {
          const relPath = mod.entries[entryKey];
          if (!relPath || !options?.modStorage) {
            throw new Error(`Mod「${mod.gameId}」缺少本地客户端入口（${entryKey}）`);
          }
          const bytes = await options.modStorage.getModFile(mod.gameId, relPath);
          if (disposed || getGen(mod.gameId) !== genAtStart) {
            throw new Error(`Mod「${mod.gameId}」加载已取消（已被卸载或升级）`);
          }
          if (!bytes) {
            throw new Error(`未在浏览器 OPFS 存储中找到 Mod「${mod.gameId}」的入口文件`);
          }
          if (typeof URL.createObjectURL !== 'function') {
            throw new Error('当前运行环境不支持 Blob URL 动态模块加载');
          }
          const blob = new Blob([copyToArrayBuffer(bytes)], { type: 'text/javascript' });
          moduleUrl = URL.createObjectURL(blob);
          createdBlobUrl = moduleUrl;
          recordBlobUrl(mod.gameId, moduleUrl);
        }

        try {
          const ns = await importFn(moduleUrl);
          if (disposed || getGen(mod.gameId) !== genAtStart) {
            if (createdBlobUrl) revokeSingleBlob(mod.gameId, createdBlobUrl);
            throw new Error(`Mod「${mod.gameId}」加载已取消（已被卸载或升级）`);
          }
          if (typeof ns !== 'object' || ns === null) {
            throw new Error(`Mod「${mod.gameId}」入口模块未导出有效对象`);
          }
          return ns as Record<string, unknown>;
        } catch (err) {
          if (createdBlobUrl) {
            revokeSingleBlob(mod.gameId, createdBlobUrl);
          }
          throw err;
        }
      })().catch((err) => {
        if (moduleCache.get(cacheKey) === promise) {
          moduleCache.delete(cacheKey);
        }
        throw err;
      });

      moduleCache.set(cacheKey, promise);
      return promise;
    },

    evictGame(gameId: string): void {
      bumpGen(gameId);
      const prefix = `${gameId}:`;
      for (const key of Array.from(moduleCache.keys())) {
        if (key.startsWith(prefix)) {
          moduleCache.delete(key);
        }
      }
      revokeGameBlobs(gameId);
    },

    disposeAll(): void {
      disposed = true;
      for (const gameId of Array.from(gameGenerations.keys())) {
        bumpGen(gameId);
      }
      moduleCache.clear();
      for (const gameId of Array.from(blobUrlsByGame.keys())) {
        revokeGameBlobs(gameId);
      }
    },
  };
}

type MountFunction<TCtx> = (container: HTMLElement, ctx: TCtx) => MountedHandle<TCtx>;

function resolveExportedMountFn<TCtx>(
  ns: Record<string, unknown>,
  preferredNames: readonly string[],
): MountFunction<TCtx> {
  for (const name of preferredNames) {
    if (typeof ns[name] === 'function') {
      return ns[name] as MountFunction<TCtx>;
    }
  }
  throw new Error(`Mod 模块缺少预期的挂载导出函数（${preferredNames.join(' / ')}）`);
}

function validateMountedHandle<TCtx>(candidate: unknown): MountedHandle<TCtx> {
  if (
    typeof candidate !== 'object' ||
    candidate === null ||
    typeof (candidate as { update?: unknown }).update !== 'function' ||
    typeof (candidate as { unmount?: unknown }).unmount !== 'function'
  ) {
    throw new Error('Mod 挂载函数未返回符合契约的 { update, unmount } 句柄');
  }
  return candidate as MountedHandle<TCtx>;
}

function renderStatusBox(
  container: HTMLElement,
  testId: string,
  title: string,
  detail?: string,
  onExit?: () => void,
): void {
  container.replaceChildren();
  const wrapper = document.createElement('div');
  wrapper.setAttribute('data-testid', testId);
  wrapper.style.cssText =
    'display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:32px;min-height:200px;color:#e2e8f0;background:#0f172a;border-radius:12px;text-align:center;';
  const heading = document.createElement('p');
  heading.style.cssText = 'font-size:14px;font-weight:700;margin:0;';
  heading.textContent = title;
  wrapper.appendChild(heading);

  if (detail) {
    const desc = document.createElement('p');
    desc.style.cssText = 'font-size:12px;color:#94a3b8;max-width:480px;margin:0;';
    desc.textContent = detail;
    wrapper.appendChild(desc);
  }
  if (onExit) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = portalI18n.t('backToShelfBtn');
    btn.style.cssText =
      'margin-top:6px;padding:6px 14px;border-radius:8px;border:none;background:#0284c7;color:#fff;font-size:12px;font-weight:600;cursor:pointer;';
    btn.addEventListener('click', onExit);
    wrapper.appendChild(btn);
  }
  container.appendChild(wrapper);
}

function extractExitHandler(ctx: object): (() => void) | undefined {
  const maybe = (ctx as { onExitToShelf?: unknown }).onExitToShelf;
  return typeof maybe === 'function' ? (maybe as () => void) : undefined;
}

function createLazyMountWrapper<TCtx extends object>(
  loadModule: () => Promise<Record<string, unknown>>,
  preferredExportNames: readonly string[],
): MountFunction<TCtx> {
  return (container: HTMLElement, initialCtx: TCtx): MountedHandle<TCtx> => {
    let latestCtx = initialCtx;
    let innerHandle: MountedHandle<TCtx> | null = null;
    let unmounted = false;

    renderStatusBox(container, 'mod-mount-loading', portalI18n.t('modMountLoading'));

    void loadModule()
      .then((ns) => {
        if (unmounted) return;
        const mountFn = resolveExportedMountFn<TCtx>(ns, preferredExportNames);
        container.replaceChildren();
        innerHandle = validateMountedHandle<TCtx>(mountFn(container, latestCtx));
      })
      .catch((err) => {
        if (unmounted) return;
        const detail = err instanceof Error ? err.message : String(err);
        renderStatusBox(
          container,
          'mod-mount-error',
          portalI18n.t('modMountErrorTitle'),
          detail,
          extractExitHandler(latestCtx),
        );
      });

    return {
      update(nextCtx: TCtx): void {
        latestCtx = nextCtx;
        if (!unmounted && innerHandle) {
          innerHandle.update(nextCtx);
        }
      },
      unmount(): void {
        if (unmounted) return;
        unmounted = true;
        if (innerHandle) {
          innerHandle.unmount();
          innerHandle = null;
        } else {
          container.replaceChildren();
        }
      },
    };
  };
}

function createMissingPrototypeFallback(): MountFunction<PrototypeHostContext> {
  return (container, ctx) => {
    renderStatusBox(
      container,
      'mod-no-prototype',
      portalI18n.t('modNoPrototypeHint'),
      undefined,
      ctx.onExitToShelf,
    );
    return {
      update() {},
      unmount() {
        container.replaceChildren();
      },
    };
  };
}

/**
 * Adapts an InstalledModSummary into a runtime PortalGameEntry using dynamic ESM loading.
 */
export function modSummaryToPortalGameEntry(
  mod: InstalledModSummary,
  cache: ModDynamicRuntimeCache,
): PortalGameEntry {
  const mountApp = mod.hasApp
    ? createLazyMountWrapper<GameHostContext>(
        () => cache.loadModule(mod, 'app'),
        ['mountApp', 'default'],
      )
    : undefined;

  const mountPrototype = mod.hasPrototype
    ? createLazyMountWrapper<PrototypeHostContext>(
        () => cache.loadModule(mod, 'prototype'),
        ['mountPrototype', 'default'],
      )
    : createMissingPrototypeFallback();

  const mountSlotPreview = mod.hasPreview
    ? createLazyMountWrapper<SlotPreviewContext>(
        () => cache.loadModule(mod, 'preview'),
        ['mountSlotPreview', 'default'],
      )
    : undefined;

  return {
    gameId: mod.gameId,
    title: mod.title,
    subtitle: mod.subtitle,
    playerRange: mod.playerRange,
    minPlayers: mod.minPlayers,
    maxPlayers: mod.maxPlayers,
    rendererKind: mod.rendererKind,
    slots: mod.slots,
    playtestScenarios: mod.playtestScenarios,
    ...(mod.publicSummary ? { publicSummary: mod.publicSummary } : {}),
    mountApp,
    mountPrototype,
    mountSlotPreview,
    isMod: true,
    modVersion: mod.version,
    modProfile: mod.profile,
    modSource: mod.source,
    onlineCapable: mod.onlineCapable,
  };
}
