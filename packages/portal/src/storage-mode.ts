import {
  createLocalApiPackStorage,
  createOpfsPackStorage,
  type PackStorage,
} from '@factory/asset-kit';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]', '']);

/**
 * Returns true when running on a local loopback host where the S2 local-directory
 * server API is available; non-loopback public web hosts use browser-local OPFS.
 */
export function isLoopbackHostname(hostname?: string): boolean {
  const raw =
    hostname !== undefined
      ? hostname
      : typeof globalThis.window !== 'undefined' && globalThis.window.location
        ? globalThis.window.location.hostname
        : '';
  const normalized = raw.trim().toLowerCase();
  if (LOOPBACK_HOSTS.has(normalized)) return true;
  // Treat 127.x.y.z loopback range as local self-hosted.
  return /^127\.(?:\d{1,3}\.){2}\d{1,3}$/.test(normalized);
}

export interface ResolvedPortalStorage {
  storage: PackStorage;
  usesRemoteLocalDirStorage: boolean;
}

export function resolvePortalPackStorage(params: {
  storage?: PackStorage;
  fetchImpl?: typeof fetch;
  hostname?: string;
}): ResolvedPortalStorage {
  if (params.storage) {
    return {
      storage: params.storage,
      usesRemoteLocalDirStorage: params.storage.kind === 'local-dir',
    };
  }
  if (isLoopbackHostname(params.hostname)) {
    return {
      storage: createLocalApiPackStorage({ fetchImpl: params.fetchImpl }),
      usesRemoteLocalDirStorage: true,
    };
  }
  return {
    storage: createOpfsPackStorage(),
    usesRemoteLocalDirStorage: false,
  };
}
