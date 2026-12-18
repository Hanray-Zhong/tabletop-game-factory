import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createMemoryModStorage,
  createMemoryPackStorage,
  createTgmModArchive,
  validateSlotsManifest,
  type GameHostContext,
  type PrototypeHostContext,
} from '@factory/asset-kit';
import { App } from '../src/App.js';

function makeModSlotsJson(gameId: string): string {
  return JSON.stringify(
    validateSlotsManifest({
      gameId,
      schemaVersion: 1,
      defaultStrings: { CARD_MOD_01: '动态卡甲' },
      slots: [
        {
          slotId: 'CARD_MOD_01',
          assetType: 'card',
          aspectRatio: 0.714,
          allowedRenderModes: ['artwork-only'],
          placeholder: { label: '动态卡甲', colorGroup: 'sky', symbol: 'M1' },
        },
      ],
    }),
  );
}

const VALID_RULES_ESM = `
export const gameDefinition = {
  id: 'beta-mod',
  minPlayers: 2,
  maxPlayers: 2,
  createInitialState() { return {}; },
  validateAction() { return { valid: true }; },
  getLegalActions() { return []; },
  applyAction(s) { return { state: s, events: [] }; },
  projectPlayerView(s) { return s; },
  getOutcome() { return null; },
  getActivePlayerId() { return 'p1'; },
};
export default gameDefinition;
`;

function createMockFile(name: string, bytes: Uint8Array): File {
  const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength));
  copy.set(bytes);
  return new File([copy], name, { type: 'application/zip' });
}

describe('Portal dynamic .tgm Mod loader, shelf UI, and asset-manager merge (M3.2)', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('imports C1 mod into local storage, merges into asset-manager, upgrades to C2, mounts dynamically, and uninstalls cleanly', async () => {
    const modStorage = createMemoryModStorage();
    const packStorage = createMemoryPackStorage();

    const createdUrls: string[] = [];
    const revokedUrls: string[] = [];
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    let urlSeq = 0;
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: () => {
        urlSeq += 1;
        const url = `blob:mock-mod-${urlSeq}`;
        createdUrls.push(url);
        return url;
      },
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      value: (url: string) => {
        revokedUrls.push(url);
      },
    });

    try {
      const importModModule = vi.fn(async (url: string) => {
        if (url.endsWith('-1')) {
          return {
            mountPrototype(container: HTMLElement, ctx: PrototypeHostContext) {
              const node = document.createElement('div');
              node.setAttribute('data-testid', 'dynamic-mod-proto-mounted');
              node.textContent = `PROTO:${ctx.gameId}`;
              container.appendChild(node);
              return { update() {}, unmount() { container.replaceChildren(); } };
            },
          };
        }
        return {
          mountApp(container: HTMLElement, ctx: GameHostContext) {
            const node = document.createElement('div');
            node.setAttribute('data-testid', 'dynamic-mod-app-mounted');
            node.textContent = `APP:${ctx.gameId}:${ctx.mode}`;
            const exitBtn = document.createElement('button');
            exitBtn.setAttribute('data-testid', 'dynamic-mod-exit-btn');
            exitBtn.addEventListener('click', () => ctx.onExitToShelf());
            container.appendChild(node);
            container.appendChild(exitBtn);
            return {
              update(next: GameHostContext) {
                node.textContent = `APP:${next.gameId}:${next.mode}`;
              },
              unmount() {
                container.replaceChildren();
              },
            };
          },
        };
      });

      const c1Archive = await createTgmModArchive({
        gameId: 'beta-mod',
        title: '测试动态桌游',
        subtitle: '浏览器本地 OPFS C1 原型',
        playerRange: '2 人',
        minPlayers: 2,
        maxPlayers: 2,
        rendererKind: 'canvas-2d',
        version: '0.1.0',
        profile: 'private-mod',
        entries: {
          slots: 'slots.json',
          rules: 'server/rules.mjs',
          prototype: 'client/prototype.mjs',
        },
        files: {
          'slots.json': makeModSlotsJson('beta-mod'),
          'server/rules.mjs': VALID_RULES_ESM,
          'client/prototype.mjs': 'export default function mountPrototype() {}',
        },
      });

      const c2Archive = await createTgmModArchive({
        gameId: 'beta-mod',
        title: '测试动态桌游',
        subtitle: '完整 C2 版',
        playerRange: '2 人',
        minPlayers: 2,
        maxPlayers: 2,
        rendererKind: 'canvas-2d',
        version: '0.2.0',
        profile: 'private-mod',
        entries: {
          slots: 'slots.json',
          rules: 'server/rules.mjs',
          app: 'client/app.mjs',
          prototype: 'client/prototype.mjs',
        },
        files: {
          'slots.json': makeModSlotsJson('beta-mod'),
          'server/rules.mjs': VALID_RULES_ESM,
          'client/app.mjs': 'export default function mountApp() {}',
          'client/prototype.mjs': 'export default function mountPrototype() {}',
        },
      });

      const mockFetch = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ user: null }), { status: 200 }));

      render(
        <App
          storage={packStorage}
          modStorage={modStorage}
          importModModule={importModModule}
          fetchImpl={mockFetch}
          hostname="games.example.com"
          initialEntries={['/']}
        />,
      );

      // 1. Import C1 prototype-only .tgm on shelf
      const fileInput = screen.getByTestId('shelf-import-mod-input') as HTMLInputElement;
      fireEvent.change(fileInput, {
        target: { files: [createMockFile('beta-mod-v0.1.0.tgm', c1Archive.bytes)] },
      });

      await waitFor(() => {
        expect(screen.getByTestId('shelf-game-beta-mod')).toBeInTheDocument();
      });
      expect(screen.getByTestId('shelf-mod-badge-beta-mod')).toHaveTextContent('Mod v0.1.0');
      expect(screen.getByTestId('shelf-prototype-only-beta-mod')).toBeInTheDocument();
      expect(screen.getByTestId('shelf-play-solo-beta-mod')).toBeDisabled();
      expect(screen.getByTestId('shelf-create-room-beta-mod')).toBeDisabled();

      // 2. Navigate to C1 prototype and verify dynamic ESM mount
      fireEvent.click(screen.getByTestId('shelf-prototype-beta-mod'));
      await waitFor(() => {
        expect(screen.getByTestId('dynamic-mod-proto-mounted')).toHaveTextContent('PROTO:beta-mod');
      });

      // 3. Navigate to /asset-manager and verify dynamic merge exposes beta-mod slots
      fireEvent.click(screen.getByTestId('nav-asset-manager'));
      await waitFor(() => {
        expect(screen.getByTestId('am-game-select')).toBeInTheDocument();
      });
      const gameSelect = screen.getByTestId('am-game-select') as HTMLSelectElement;
      expect(Array.from(gameSelect.options).map((o) => o.value)).toContain('beta-mod');

      // 4. Back to shelf and upgrade v0.1.0 -> v0.2.0 (C2 full app)
      fireEvent.click(screen.getByTestId('nav-shelf'));
      await waitFor(() => {
        expect(screen.getByTestId('shelf-import-mod-input')).toBeInTheDocument();
      });
      fireEvent.change(screen.getByTestId('shelf-import-mod-input'), {
        target: { files: [createMockFile('beta-mod-v0.2.0.tgm', c2Archive.bytes)] },
      });

      await waitFor(() => {
        expect(screen.getByTestId('shelf-mod-badge-beta-mod')).toHaveTextContent('Mod v0.2.0');
      });
      expect(screen.queryByTestId('shelf-prototype-only-beta-mod')).not.toBeInTheDocument();
      // Browser-local OPFS mod allows solo play, keeps online room creation disabled (P-1)
      expect(screen.getByTestId('shelf-create-room-beta-mod')).toBeDisabled();

      // Launch solo game and confirm dynamic mountApp runs
      fireEvent.click(screen.getByTestId('shelf-play-solo-beta-mod'));
      await waitFor(() => {
        expect(screen.getByTestId('dynamic-mod-app-mounted')).toHaveTextContent('APP:beta-mod:solo');
      });

      // Exit back to shelf and uninstall the mod cleanly
      fireEvent.click(screen.getByTestId('dynamic-mod-exit-btn'));
      await waitFor(() => {
        expect(screen.getByTestId('shelf-uninstall-mod-beta-mod')).toBeInTheDocument();
      });
      fireEvent.click(screen.getByTestId('shelf-uninstall-mod-beta-mod'));
      await waitFor(() => {
        expect(screen.queryByTestId('shelf-game-beta-mod')).not.toBeInTheDocument();
      });
      expect(createdUrls.length).toBeGreaterThanOrEqual(2);
      expect(revokedUrls.length).toBeGreaterThanOrEqual(2);

      // Attempting to overwrite built-in reference-duel shows clear zh-CN error banner
      const conflictArchive = await createTgmModArchive({
        gameId: 'reference-duel',
        title: '冲突包',
        subtitle: '禁止覆盖内置',
        playerRange: '2 人',
        minPlayers: 2,
        maxPlayers: 2,
        rendererKind: 'canvas-2d',
        version: '1.0.0',
        profile: 'private-mod',
        entries: { slots: 'slots.json', rules: 'server/rules.mjs', app: 'client/app.mjs' },
        files: {
          'slots.json': makeModSlotsJson('reference-duel'),
          'server/rules.mjs': VALID_RULES_ESM.replace('beta-mod', 'reference-duel'),
          'client/app.mjs': 'export default function mountApp() {}',
        },
      });
      fireEvent.change(screen.getByTestId('shelf-import-mod-input'), {
        target: { files: [createMockFile('conflict.tgm', conflictArchive.bytes)] },
      });
      await waitFor(() => {
        expect(screen.getByTestId('shelf-mod-error')).toHaveTextContent('禁止覆盖或卸载内置游戏');
      });
    } finally {
      Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: origCreate });
      Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: origRevoke });
    }
  });

  it('syncs /asset-manager/:modGameId after async Mod list loads, revokes Blob URLs on failed import, and handles invalid mount handles (P1-10, P1-11, P2-15)', async () => {
    const modStorage = createMemoryModStorage();
    const packStorage = createMemoryPackStorage();

    const c2Archive = await createTgmModArchive({
      gameId: 'beta-mod',
      title: '冷启动模组',
      subtitle: '直达资源中心回归',
      playerRange: '2 人',
      minPlayers: 2,
      maxPlayers: 2,
      rendererKind: 'canvas-2d',
      version: '0.2.0',
      profile: 'private-mod',
      entries: { slots: 'slots.json', rules: 'server/rules.mjs', app: 'client/app.mjs' },
      files: {
        'slots.json': makeModSlotsJson('beta-mod'),
        'server/rules.mjs': VALID_RULES_ESM,
        'client/app.mjs': 'export default function mountApp() {}',
      },
    });
    await modStorage.importMod(c2Archive.bytes);

    // Simulate slow async listMods() on cold start to /asset-manager/beta-mod
    let releaseList!: () => void;
    const delayedStorage = {
      ...modStorage,
      async listMods() {
        await new Promise<void>((r) => {
          releaseList = r;
        });
        return modStorage.listMods();
      },
    };

    const mockFetch = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ user: null }), { status: 200 }));

    render(
      <App
        storage={packStorage}
        modStorage={delayedStorage}
        fetchImpl={mockFetch}
        hostname="games.example.com"
        initialEntries={['/asset-manager/beta-mod']}
      />,
    );

    // Before listMods resolves, built-in fallback is shown; once listMods resolves, select switches to beta-mod!
    await waitFor(() => {
      expect(typeof releaseList).toBe('function');
    });
    releaseList();

    await waitFor(() => {
      const sel = screen.getByTestId('am-game-select') as HTMLSelectElement;
      expect(sel.value).toBe('beta-mod');
    });

    // Test Blob URL revocation on failed dynamic import (P1-10)
    const created: string[] = [];
    const revoked: string[] = [];
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: () => {
        const u = `blob:fail-${created.length + 1}`;
        created.push(u);
        return u;
      },
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      value: (u: string) => revoked.push(u),
    });
    try {
      const { createModDynamicRuntimeCache, modSummaryToPortalGameEntry } = await import(
        '../src/mods/mod-loader.js'
      );
      const summary = (await modStorage.listMods())[0]!;

      const failCache = createModDynamicRuntimeCache({
        modStorage,
        importModule: async () => {
          throw new Error('模拟加载异常');
        },
      });
      await expect(failCache.loadModule(summary, 'app')).rejects.toThrow('模拟加载异常');
      expect(created).toHaveLength(1);
      expect(revoked).toEqual(created);

      // Invalid mount handle renders zh-CN mod-mount-error cleanly (P2-15)
      const badHandleCache = createModDynamicRuntimeCache({
        modStorage,
        importModule: async () => ({
          mountApp: () => ({ notAHandle: true }),
        }),
      });
      const entry = modSummaryToPortalGameEntry(summary, badHandleCache);
      const host = document.createElement('div');
      const handle = entry.mountApp!(host, {} as GameHostContext);
      await waitFor(() => {
        expect(host.querySelector('[data-testid="mod-mount-error"]')?.textContent).toContain(
          'update, unmount',
        );
      });
      expect(() => handle.unmount()).not.toThrow();
      badHandleCache.disposeAll();
    } finally {
      Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: origCreate });
      Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: origRevoke });
    }
  });
});
