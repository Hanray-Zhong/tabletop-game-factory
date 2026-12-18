import { describe, expect, it } from 'vitest';
import { createMemoryPackStorage } from '@factory/asset-kit';
import { isLoopbackHostname, resolvePortalPackStorage } from '../src/storage-mode.js';

describe('Portal adaptive storage driver selection (M3.1)', () => {
  it('identifies loopback vs public web hostnames accurately', () => {
    expect(isLoopbackHostname('127.0.0.1')).toBe(true);
    expect(isLoopbackHostname('localhost')).toBe(true);
    expect(isLoopbackHostname('::1')).toBe(true);
    expect(isLoopbackHostname('[::1]')).toBe(true);
    expect(isLoopbackHostname('127.0.0.5')).toBe(true);
    expect(isLoopbackHostname('')).toBe(true);

    expect(isLoopbackHostname('games.example.com')).toBe(false);
    expect(isLoopbackHostname('192.168.1.20')).toBe(false);
  });

  it('selects S2 local-dir on loopback, OPFS on public hosts, and preserves injected storage', () => {
    const localResolved = resolvePortalPackStorage({ hostname: '127.0.0.1' });
    expect(localResolved.storage.kind).toBe('local-dir');
    expect(localResolved.usesRemoteLocalDirStorage).toBe(true);

    const publicResolved = resolvePortalPackStorage({ hostname: 'games.example.com' });
    expect(publicResolved.storage.kind).toBe('opfs');
    expect(publicResolved.usesRemoteLocalDirStorage).toBe(false);

    const customStorage = createMemoryPackStorage();
    const customResolved = resolvePortalPackStorage({
      storage: customStorage,
      hostname: '127.0.0.1',
    });
    expect(customResolved.storage).toBe(customStorage);
    expect(customResolved.usesRemoteLocalDirStorage).toBe(false);
  });
});
