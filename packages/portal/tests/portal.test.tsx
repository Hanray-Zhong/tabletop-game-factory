import React from 'react';
import '@testing-library/jest-dom/vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  LocalApiStorageError,
  createMemoryPackStorage,
  generateMockPacks,
  validateSlotsManifest,
  type FrameworkAgnosticGameAdapter,
  type GameHostContext,
  type PackStorage,
} from '@factory/asset-kit';
import {
  REFERENCE_DUEL_SLOTS,
  mountReferenceDuelSlotPreview,
} from '@game/reference-duel-assets';
import { mountReferenceDuelPrototype } from '@game/reference-duel-prototype';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App.js';
import { AuthProvider } from '../src/AuthContext.js';
import { GameRoute } from '../src/GameRoute.js';
import { PrototypeRoute } from '../src/PrototypeRoute.js';
import { getPortalGame, type PortalGameEntry } from '../src/game-registry.js';

function createArchiveFile(filename: string, bytes: Uint8Array): File {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new File([copy], filename, { type: 'application/zip' });
}

function createGuestFetchMock(): typeof fetch {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.endsWith('/api/auth/me')) {
      return new Response(JSON.stringify({ user: null }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({ code: 'NOT_FOUND', message: 'Not Found' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as unknown as typeof fetch;
}

class MockLobbyWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: MockLobbyWebSocket[] = [];

  readonly url: string;
  readyState = MockLobbyWebSocket.CONNECTING;
  sent: Array<Record<string, unknown>> = [];
  closed = false;
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    MockLobbyWebSocket.instances.push(this);
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }

  close(): void {
    this.closed = true;
    this.readyState = MockLobbyWebSocket.CLOSED;
    this.onclose?.(new Event('close') as CloseEvent);
  }

  simulateOpen(): void {
    this.readyState = MockLobbyWebSocket.OPEN;
    this.onopen?.(new Event('open'));
  }

  simulateServerMessage(payload: unknown): void {
    this.onmessage?.({ data: JSON.stringify(payload) } as MessageEvent);
  }
}

afterEach(() => {
  cleanup();
  MockLobbyWebSocket.instances = [];
  sessionStorage.clear();
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('@factory/portal 平台外壳、货架、统一大厅与 1B 全视口宿主', () => {
  it('renders zh-CN game shelf with top navbar, hides navbar completely on /games/:gameId, and hot-swaps packs inside game modal', async () => {
    const user = userEvent.setup();
    const storage = createMemoryPackStorage();
    const mocks = await generateMockPacks(REFERENCE_DUEL_SLOTS);
    let sessionUser: {
      id: string;
      username: string;
      nickname: string;
      localPacksDir: string | null;
      activePacks: Record<string, string>;
    } | null = null;
    const sessionFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/api/auth/me')) {
        return new Response(JSON.stringify({ user: sessionUser }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/api/auth/login')) {
        sessionUser = {
          id: 'u-portal-1',
          username: 'tester',
          nickname: '测试员',
          localPacksDir: '/tmp/portal-test-packs',
          activePacks: {},
        };
        return new Response(JSON.stringify({ user: sessionUser }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ code: 'NOT_FOUND', message: 'Not Found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as unknown as typeof fetch;

    const originalCreate = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
    const originalRevoke = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
    let nextUrlId = 0;
    const liveUrls = new Set<string>();
    Object.defineProperty(URL, 'createObjectURL', {
      value: vi.fn(() => {
        const url = `blob:portal-strict-${++nextUrlId}`;
        liveUrls.add(url);
        return url;
      }),
      configurable: true,
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      value: vi.fn((url: string) => {
        liveUrls.delete(url);
      }),
      configurable: true,
    });

    try {
      render(
        <React.StrictMode>
          <MemoryRouter initialEntries={['/']}>
            <App storage={storage} fetchImpl={sessionFetch} />
          </MemoryRouter>
        </React.StrictMode>,
      );

      // 1. 首页展示中文货架与顶层导航
      expect(screen.getByTestId('portal-shelf')).toBeInTheDocument();
      expect(screen.getByTestId('nav-shelf')).toHaveTextContent('游戏货架');
      expect(screen.getByTestId('nav-rooms')).toHaveTextContent('房间大厅');
      expect(screen.getByTestId('nav-asset-manager')).toHaveTextContent('资源中心');
      expect(screen.getByTestId('auth-open-btn')).toBeInTheDocument();

      const shelfCard = screen.getByTestId('shelf-game-reference-duel');
      expect(shelfCard).toHaveTextContent('参考对决');
      expect(screen.getByTestId('shelf-active-pack-reference-duel')).toHaveTextContent('占位模式');
      expect(shelfCard.textContent ?? '').not.toMatch(/Play Solo|Asset Manager|Placeholder \(None\)/);

      // 2. 跳转 C1 灰盒原型（保留顶栏）
      await user.click(screen.getByTestId('shelf-prototype-reference-duel'));
      expect(screen.getByTestId('prototype-phase')).toBeInTheDocument();
      expect(screen.getByTestId('nav-shelf')).toBeInTheDocument();

      // 3. 跳转统一资源中心（未登录时零错误横幅），登录后导入 artworkOnly 资源包
      await user.click(screen.getByTestId('nav-asset-manager'));
      expect(screen.queryByTestId('am-error-banner')).toBeNull();
      await user.click(screen.getByTestId('am-request-login-btn'));
      await user.type(screen.getByTestId('auth-username-input'), 'tester');
      await user.type(screen.getByTestId('auth-password-input'), 'secret123');
      await user.click(screen.getByTestId('auth-login-submit'));
      await waitFor(() => {
        expect(screen.getByTestId('auth-user-badge')).toHaveTextContent('测试员');
      });

      const importInput = screen.getByTestId('am-import-tgp') as HTMLInputElement;
      await user.upload(importInput, createArchiveFile('artwork.tgp', mocks.artworkOnly));

      await waitFor(() => {
        expect(screen.getByTestId('am-active-pack')).toHaveTextContent('Mock Artwork-Only');
      });

      // 返回货架确认已更新激活包展示
      await user.click(screen.getByTestId('nav-shelf'));
      await waitFor(() => {
        expect(screen.getByTestId('shelf-active-pack-reference-duel')).toHaveTextContent(
          'Mock Artwork-Only',
        );
      });

      // 4. 进入 /games/reference-duel：1B 全视口接管，顶层导航栏与账号栏 100% 隐藏
      await user.click(screen.getByTestId('shelf-play-solo-reference-duel'));
      expect(screen.queryByTestId('nav-shelf')).toBeNull();
      expect(screen.queryByTestId('nav-rooms')).toBeNull();
      expect(screen.queryByTestId('nav-asset-manager')).toBeNull();
      expect(screen.queryByTestId('auth-open-btn')).toBeNull();
      expect(screen.queryByTestId('auth-user-badge')).toBeNull();

      const viewport = screen.getByTestId('game-route-viewport');
      expect(viewport.className).toMatch(/h-screen/);
      expect(viewport.className).toMatch(/w-screen/);
      expect(viewport.className).toMatch(/overflow-hidden/);

      await waitFor(() => {
        expect(screen.getByTestId('game-active-pack-badge')).toHaveTextContent(
          'mock-reference-duel-artwork-only',
        );
      });

      const artworkImages = screen.getAllByTestId('card-artwork-img');
      expect(artworkImages.length).toBeGreaterThanOrEqual(1);
      expect(liveUrls.has(artworkImages[0]!.getAttribute('src') ?? '')).toBe(true);

      // 5. 局内先掷骰进入 MAIN 阶段，再打开资源模态框卸载激活包，验证不重置对局
      await user.click(screen.getByTestId('game-roll-btn'));
      expect(screen.getByTestId('game-phase')).toHaveAttribute('data-phase', 'MAIN');

      await user.click(screen.getByTestId('game-open-asset-manager'));
      expect(screen.getByTestId('game-asset-manager-modal')).toBeInTheDocument();

      await user.click(screen.getByTestId('am-uninstall-btn'));
      await waitFor(async () => {
        expect(await storage.getActivePack('reference-duel')).toBeNull();
      });

      await user.click(screen.getByTestId('game-asset-manager-close'));
      expect(screen.queryByTestId('game-asset-manager-modal')).toBeNull();

      await waitFor(() => {
        expect(screen.getByTestId('game-active-pack-badge')).toHaveTextContent(/占位/);
      });
      expect(screen.getByTestId('game-phase')).toHaveAttribute('data-phase', 'MAIN');

      // 离开游戏回到货架，所有旧 ObjectURL 应全部释放
      await user.click(screen.getByTestId('game-exit-shelf'));
      await waitFor(() => {
        expect(screen.getByTestId('portal-shelf')).toBeInTheDocument();
      });
      expect(liveUrls.size).toBe(0);
    } finally {
      if (originalCreate) Object.defineProperty(URL, 'createObjectURL', originalCreate);
      else Reflect.deleteProperty(URL, 'createObjectURL');
      if (originalRevoke) Object.defineProperty(URL, 'revokeObjectURL', originalRevoke);
      else Reflect.deleteProperty(URL, 'revokeObjectURL');
    }
  });

  it('mounts a zero-React vanilla DOM+Canvas dummy game once, updates via handle.update() on hot-swap without remounting, and calls unmount() on exit', async () => {
    const user = userEvent.setup();
    const storage = createMemoryPackStorage();
    const guestFetch = createGuestFetchMock();

    const dummySlots = validateSlotsManifest({
      gameId: 'vanilla-board',
      schemaVersion: 1,
      defaultStrings: {
        GAME_TITLE: '原生画布测试棋盘',
        MAIN_TOKEN: '测试棋子',
      },
      slots: [
        {
          slotId: 'MAIN_TOKEN',
          assetType: 'token',
          aspectRatio: 1,
          allowedRenderModes: ['artwork-only'],
          placeholder: { label: '测试棋子', colorGroup: 'amber', symbol: 'VT' },
        },
      ],
    });
    const dummyMocks = await generateMockPacks(dummySlots);

    let mountCount = 0;
    let updateCount = 0;
    let unmountCount = 0;
    const receivedPackIds: Array<string | null> = [];

    const dummyGame: FrameworkAgnosticGameAdapter = {
      gameId: 'vanilla-board',
      title: '原生画布测试棋盘',
      subtitle: '零 React 原生 DOM 与 Canvas 适配器',
      playerRange: '2 人',
      rendererKind: 'canvas-2d',
      slots: dummySlots,
      mountApp(container: HTMLElement, initialCtx: GameHostContext) {
        mountCount += 1;
        let currentCtx = initialCtx;
        let localCounter = 1;
        receivedPackIds.push(currentCtx.activePackMeta?.packId ?? null);

        const root = document.createElement('div');
        root.setAttribute('data-testid', 'vanilla-game-root');

        const canvas = document.createElement('canvas');
        canvas.setAttribute('data-testid', 'vanilla-game-canvas');
        root.appendChild(canvas);

        const packBadge = document.createElement('span');
        packBadge.setAttribute('data-testid', 'vanilla-pack-id');
        packBadge.textContent = currentCtx.activePackMeta?.packId ?? 'placeholder';
        root.appendChild(packBadge);

        const turnBtn = document.createElement('button');
        turnBtn.type = 'button';
        turnBtn.setAttribute('data-testid', 'vanilla-turn-btn');
        turnBtn.textContent = `turn:${localCounter}`;
        turnBtn.addEventListener('click', () => {
          localCounter += 1;
          turnBtn.textContent = `turn:${localCounter}`;
        });
        root.appendChild(turnBtn);

        const openAmBtn = document.createElement('button');
        openAmBtn.type = 'button';
        openAmBtn.setAttribute('data-testid', 'vanilla-open-am-btn');
        openAmBtn.textContent = 'open-am';
        openAmBtn.addEventListener('click', () => currentCtx.onOpenAssetManager());
        root.appendChild(openAmBtn);

        const exitBtn = document.createElement('button');
        exitBtn.type = 'button';
        exitBtn.setAttribute('data-testid', 'vanilla-exit-btn');
        exitBtn.textContent = 'exit';
        exitBtn.addEventListener('click', () => currentCtx.onExitToShelf());
        root.appendChild(exitBtn);

        container.appendChild(root);

        return {
          update(nextCtx: GameHostContext) {
            updateCount += 1;
            currentCtx = nextCtx;
            receivedPackIds.push(currentCtx.activePackMeta?.packId ?? null);
            packBadge.textContent = currentCtx.activePackMeta?.packId ?? 'placeholder';
          },
          unmount() {
            unmountCount += 1;
            root.remove();
          },
        };
      },
      mountPrototype(container: HTMLElement) {
        const el = document.createElement('div');
        el.setAttribute('data-testid', 'vanilla-proto');
        container.appendChild(el);
        return {
          update() {},
          unmount() {
            el.remove();
          },
        };
      },
      mountSlotPreview(container: HTMLElement, ctx) {
        return mountReferenceDuelSlotPreview(container, ctx);
      },
    };

    render(
      <App
        games={[dummyGame]}
        storage={storage}
        fetchImpl={guestFetch}
        initialEntries={['/games/vanilla-board']}
      />,
    );

    expect(screen.queryByTestId('nav-shelf')).toBeNull();
    expect(screen.getByTestId('vanilla-game-root')).toBeInTheDocument();
    expect(screen.getByTestId('vanilla-game-canvas').tagName.toLowerCase()).toBe('canvas');
    expect(mountCount).toBe(1);
    expect(unmountCount).toBe(0);

    // 推进局内 DOM 状态
    await user.click(screen.getByTestId('vanilla-turn-btn'));
    expect(screen.getByTestId('vanilla-turn-btn')).toHaveTextContent('turn:2');

    // 打开局内资源热更新模态框并导入资源包
    await user.click(screen.getByTestId('vanilla-open-am-btn'));
    expect(screen.getByTestId('game-asset-manager-modal')).toBeInTheDocument();

    const importInput = screen.getByTestId('am-import-tgp') as HTMLInputElement;
    await user.upload(importInput, createArchiveFile('vanilla.tgp', dummyMocks.artworkOnly));

    await waitFor(() => {
      expect(screen.getByTestId('vanilla-pack-id')).toHaveTextContent('mock-vanilla-board-artwork-only');
    });

    // 仅触发 handle.update()，绝不销毁重建
    expect(mountCount).toBe(1);
    expect(updateCount).toBeGreaterThanOrEqual(1);
    expect(unmountCount).toBe(0);
    expect(receivedPackIds).toContain('mock-vanilla-board-artwork-only');
    expect(screen.getByTestId('vanilla-turn-btn')).toHaveTextContent('turn:2');

    // 退出回到货架，调用 handle.unmount() 并恢复顶栏
    await user.click(screen.getByTestId('game-asset-manager-close'));
    await user.click(screen.getByTestId('vanilla-exit-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('portal-shelf')).toBeInTheDocument();
    });
    expect(screen.getByTestId('nav-shelf')).toBeInTheDocument();
    expect(unmountCount).toBe(1);
  });

  it('supports unauthenticated guest fallback on 401/LOCAL_DIR_NOT_SET errors and full auth + localPacksDir persistence', async () => {
    const user = userEvent.setup();
    const guestFetch = createGuestFetchMock();

    const unauthorizedStorage: PackStorage = {
      importPack: vi.fn().mockRejectedValue(new LocalApiStorageError(401, 'UNAUTHORIZED', 'Auth required')),
      listPacks: vi.fn().mockRejectedValue(new LocalApiStorageError(401, 'UNAUTHORIZED', 'Auth required')),
      getActivePack: vi
        .fn()
        .mockRejectedValue(new LocalApiStorageError(400, 'LOCAL_DIR_NOT_SET', 'Local dir not set')),
      getActivePackId: vi
        .fn()
        .mockRejectedValue(new LocalApiStorageError(401, 'UNAUTHORIZED', 'Auth required')),
      setActivePack: vi.fn().mockRejectedValue(new LocalApiStorageError(401, 'UNAUTHORIZED', 'Auth required')),
      deletePack: vi.fn().mockRejectedValue(new LocalApiStorageError(401, 'UNAUTHORIZED', 'Auth required')),
    };

    render(
      <MemoryRouter initialEntries={['/']}>
        <App storage={unauthorizedStorage} fetchImpl={guestFetch} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('shelf-active-pack-reference-duel')).toHaveTextContent('占位模式');
    });

    await user.click(screen.getByTestId('shelf-play-solo-reference-duel'));
    expect(screen.getByTestId('reference-duel-app')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByTestId('game-active-pack-badge')).toHaveTextContent(/占位/);
    });
    cleanup();

    // 验证账号注册、本地目录保存与退出登录流程
    let currentUser: {
      id: string;
      username: string;
      nickname: string;
      localPacksDir: string | null;
      activePacks: Record<string, string>;
    } | null = null;

    const authFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const bodyText = typeof init?.body === 'string' ? init.body : '';
      const payload = bodyText ? (JSON.parse(bodyText) as Record<string, unknown>) : {};

      if (url.endsWith('/api/auth/me')) {
        return new Response(JSON.stringify({ user: currentUser }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/api/auth/register')) {
        currentUser = {
          id: 'u-1',
          username: String(payload.username),
          nickname: String(payload.nickname || payload.username),
          localPacksDir: null,
          activePacks: {},
        };
        return new Response(JSON.stringify({ user: currentUser }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/api/auth/login')) {
        return new Response(
          JSON.stringify({ code: 'INVALID_CREDENTIALS', message: 'Invalid username or password' }),
          { status: 401, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/api/profile')) {
        if (!currentUser) {
          return new Response(JSON.stringify({ code: 'UNAUTHORIZED', message: 'Auth required' }), {
            status: 401,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        currentUser = {
          ...currentUser,
          ...(typeof payload.localPacksDir === 'string'
            ? { localPacksDir: payload.localPacksDir }
            : {}),
        };
        return new Response(JSON.stringify({ user: currentUser }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/api/auth/logout')) {
        currentUser = null;
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ code: 'NOT_FOUND', message: 'Not Found' }), { status: 404 });
    }) as unknown as typeof fetch;

    const memStorage = createMemoryPackStorage();
    render(
      <MemoryRouter initialEntries={['/asset-manager/reference-duel']}>
        <App storage={memStorage} fetchImpl={authFetch} />
      </MemoryRouter>,
    );

    // 访客进入资源中心时显示登录提示按钮
    await waitFor(() => {
      expect(screen.getByTestId('am-request-login-btn')).toBeInTheDocument();
    });

    await user.click(screen.getByTestId('auth-open-btn'));
    await user.type(screen.getByTestId('auth-username-input'), 'alice');
    await user.type(screen.getByTestId('auth-password-input'), 'secret123');
    await user.click(screen.getByTestId('auth-login-submit'));

    await waitFor(() => {
      expect(screen.getByTestId('auth-error-banner')).toHaveTextContent('用户名或密码错误');
    });

    await user.click(screen.getByTestId('auth-register-submit'));
    await waitFor(() => {
      expect(screen.getByTestId('auth-user-badge')).toHaveTextContent('alice');
    });

    const dirInput = screen.getByTestId('am-local-dir-input');
    await user.type(dirInput, '~/tabletop-packs');
    await user.click(screen.getByTestId('am-local-dir-save'));

    await waitFor(() => {
      expect(screen.getByTestId('am-local-dir-status')).toHaveTextContent('~/tabletop-packs');
    });

    await user.click(screen.getByTestId('auth-logout-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('auth-open-btn')).toBeInTheDocument();
      expect(screen.getByTestId('am-request-login-btn')).toBeInTheDocument();
    });
    cleanup();

    // 验证 1B 游戏内资源模态框触发账号登录（即使顶栏隐藏也能弹出 auth-modal）
    render(
      <MemoryRouter initialEntries={['/games/reference-duel']}>
        <App storage={memStorage} fetchImpl={authFetch} />
      </MemoryRouter>,
    );
    expect(screen.queryByTestId('nav-shelf')).toBeNull();
    await user.click(screen.getByTestId('game-open-asset-manager'));
    await waitFor(() => {
      expect(screen.getByTestId('am-request-login-btn')).toBeInTheDocument();
    });
    await user.click(screen.getByTestId('am-request-login-btn'));
    expect(screen.getByTestId('auth-modal')).toBeInTheDocument();
    await user.type(screen.getByTestId('auth-username-input'), 'bob');
    await user.type(screen.getByTestId('auth-password-input'), 'secret123');
    await user.click(screen.getByTestId('auth-register-submit'));
    await waitFor(() => {
      expect(screen.queryByTestId('auth-modal')).toBeNull();
      expect(screen.getByTestId('am-local-dir-input')).toBeInTheDocument();
    });
  });

  it('orchestrates /rooms lobby flow (CREATE_ROOM -> SELECT_GAME -> START_GAME -> sessionStorage seat handoff -> /games/:gameId)', async () => {
    const user = userEvent.setup();
    const storage = createMemoryPackStorage();
    const guestFetch = createGuestFetchMock();

    const originalWsDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'WebSocket');
    Object.defineProperty(globalThis, 'WebSocket', {
      value: MockLobbyWebSocket,
      configurable: true,
      writable: true,
    });

    try {
      render(
        <MemoryRouter initialEntries={['/rooms']}>
          <App
            storage={storage}
            fetchImpl={guestFetch}
            serverWsUrl="ws://127.0.0.1:3001/ws"
          />
        </MemoryRouter>,
      );

      expect(MockLobbyWebSocket.instances).toHaveLength(1);
      const lobbyWs = MockLobbyWebSocket.instances[0]!;
      act(() => {
        lobbyWs.simulateOpen();
      });

      const nickInput = screen.getByTestId('room-nickname-input');
      await user.clear(nickInput);
      await user.type(nickInput, '棋手甲');

      await user.click(screen.getByTestId('room-create-online-btn'));
      expect(lobbyWs.sent).toContainEqual(
        expect.objectContaining({
          type: 'CREATE_ROOM',
          mode: 'online',
          nickname: '棋手甲',
        }),
      );

      act(() => {
        lobbyWs.simulateServerMessage({
          type: 'ROOM_JOINED',
          roomCode: 'AB12CD',
          gameId: null,
          playerId: 'p1',
          seatToken: 'tok-p1-secret',
          isHost: true,
        });
        lobbyWs.simulateServerMessage({
          type: 'ROOM_STATE',
          roomCode: 'AB12CD',
          gameId: null,
          mode: 'online',
          status: 'WAITING',
          seats: [
            { playerId: 'p1', nickname: '棋手甲', isBot: false, connected: true, isHost: true },
          ],
        });
      });

      expect(screen.getByTestId('room-code-display')).toHaveTextContent('AB12CD');
      expect(screen.getByTestId('room-start-btn')).toBeDisabled();

      // 房主选定游戏并切换 Bot 补位
      await user.selectOptions(screen.getByTestId('room-game-select'), 'reference-duel');
      expect(lobbyWs.sent).toContainEqual({
        type: 'SELECT_GAME',
        roomCode: 'AB12CD',
        gameId: 'reference-duel',
        botSeats: 0,
      });

      await user.click(screen.getByTestId('room-fill-bots-toggle'));
      expect(lobbyWs.sent).toContainEqual({
        type: 'SELECT_GAME',
        roomCode: 'AB12CD',
        gameId: 'reference-duel',
        botSeats: 1,
      });

      act(() => {
        lobbyWs.simulateServerMessage({
          type: 'ROOM_STATE',
          roomCode: 'AB12CD',
          gameId: 'reference-duel',
          mode: 'online',
          status: 'WAITING',
          seats: [
            { playerId: 'p1', nickname: '棋手甲', isBot: false, connected: true, isHost: true },
            { playerId: 'p2', nickname: 'Bot 2', isBot: true, connected: true, isHost: false },
          ],
        });
      });

      expect(screen.getByTestId('room-start-btn')).toBeEnabled();
      await user.click(screen.getByTestId('room-start-btn'));
      expect(lobbyWs.sent).toContainEqual({
        type: 'START_GAME',
        roomCode: 'AB12CD',
      });

      act(() => {
        lobbyWs.simulateServerMessage({
          type: 'ROOM_STATE',
          roomCode: 'AB12CD',
          gameId: 'reference-duel',
          mode: 'online',
          status: 'PLAYING',
          seats: [
            { playerId: 'p1', nickname: '棋手甲', isBot: false, connected: true, isHost: true },
            { playerId: 'p2', nickname: 'Bot 2', isBot: true, connected: true, isHost: false },
          ],
        });
      });

      await waitFor(() => {
        expect(screen.getByTestId('reference-duel-app')).toBeInTheDocument();
      });

      // 验证席位凭据写入 sessionStorage、大厅 WS 干净关闭且 1B 全视口隐藏顶栏
      const storedRaw = sessionStorage.getItem('tgp:seat:reference-duel:AB12CD');
      expect(storedRaw).not.toBeNull();
      expect(JSON.parse(storedRaw!)).toEqual({
        roomCode: 'AB12CD',
        playerId: 'p1',
        seatToken: 'tok-p1-secret',
        nickname: '棋手甲',
      });
      expect(lobbyWs.closed).toBe(true);
      expect(screen.queryByTestId('nav-shelf')).toBeNull();
      expect(screen.getByTestId('game-room-code')).toHaveTextContent('AB12CD');
      cleanup();

      // 验证 /rooms?game=reference-duel 预选单人建房与 /rooms/:roomCode 非房主受限视图
      render(
        <MemoryRouter initialEntries={['/rooms/XY78ZW?game=reference-duel']}>
          <App storage={storage} fetchImpl={guestFetch} serverWsUrl="ws://127.0.0.1:3001/ws" />
        </MemoryRouter>,
      );

      expect(screen.getByTestId('room-join-code-input')).toHaveValue('XY78ZW');
      expect(screen.getByTestId('room-create-game-select')).toHaveValue('reference-duel');

      const ws2 = MockLobbyWebSocket.instances[MockLobbyWebSocket.instances.length - 1]!;
      act(() => {
        ws2.simulateOpen();
      });

      await user.click(screen.getByTestId('room-create-solo-btn'));
      expect(ws2.sent).toContainEqual(
        expect.objectContaining({
          type: 'CREATE_ROOM',
          mode: 'solo',
          gameId: 'reference-duel',
          botSeats: 1,
        }),
      );

      // 模拟非房主加入状态，不应显示房主专属选游下拉与开局按钮
      act(() => {
        ws2.simulateServerMessage({
          type: 'ROOM_JOINED',
          roomCode: 'XY78ZW',
          gameId: 'reference-duel',
          playerId: 'p2',
          seatToken: 'tok-p2',
          isHost: false,
        });
        ws2.simulateServerMessage({
          type: 'ROOM_STATE',
          roomCode: 'XY78ZW',
          gameId: 'reference-duel',
          mode: 'online',
          status: 'WAITING',
          seats: [
            { playerId: 'p1', nickname: '房主', isBot: false, connected: true, isHost: true },
            { playerId: 'p2', nickname: '棋手', isBot: false, connected: true, isHost: false },
          ],
        });
      });

      expect(screen.queryByTestId('room-game-select')).toBeNull();
      expect(screen.queryByTestId('room-start-btn')).toBeNull();
      expect(screen.getByTestId('room-seat-list')).toHaveTextContent('房主');
    } finally {
      if (originalWsDescriptor) {
        Object.defineProperty(globalThis, 'WebSocket', originalWsDescriptor);
      } else {
        Reflect.deleteProperty(globalThis, 'WebSocket');
      }
    }
  });

  it('switches across games on GameRoute without GAME_ID_MISMATCH crash', async () => {
    const user = userEvent.setup();
    const storage = createMemoryPackStorage();
    const refMocks = await generateMockPacks(REFERENCE_DUEL_SLOTS);
    await storage.importPack(refMocks.artworkOnly, 'reference-duel', 1, { activate: true });

    const secondGameSlots = validateSlotsManifest({
      gameId: 'second-game',
      schemaVersion: 2,
      defaultStrings: {
        SECOND_ONLY_SLOT: '二号桌游圣物',
      },
      slots: [
        {
          slotId: 'SECOND_ONLY_SLOT',
          assetType: 'card',
          aspectRatio: 0.714,
          allowedRenderModes: ['artwork-only'],
          placeholder: { label: '二号圣物', colorGroup: 'emerald', symbol: 'SR' },
        },
      ],
    });
    const secondMocks = await generateMockPacks(secondGameSlots);
    await storage.importPack(secondMocks.artworkOnly, 'second-game', 2, { activate: true });

    const secondGameEntry: PortalGameEntry = {
      gameId: 'second-game',
      title: '二号测试桌游',
      subtitle: '多游戏切换验证适配器',
      playerRange: '2 人',
      rendererKind: 'spatial-dom',
      slots: secondGameSlots,
      mountSlotPreview: mountReferenceDuelSlotPreview,
      mountPrototype: mountReferenceDuelPrototype,
      mountApp(container: HTMLElement, ctx: GameHostContext) {
        const el = document.createElement('div');
        el.setAttribute('data-testid', 'second-game-app');
        const packEl = document.createElement('span');
        packEl.setAttribute('data-testid', 'second-game-pack');
        const labelEl = document.createElement('span');
        labelEl.setAttribute('data-testid', 'second-game-label');
        const apply = (nextCtx: GameHostContext): void => {
          packEl.textContent = nextCtx.assetResolver.getActivePackMeta()?.packId ?? 'placeholder';
          labelEl.textContent = nextCtx.stringResolver.resolve('SECOND_ONLY_SLOT');
        };
        apply(ctx);
        el.appendChild(packEl);
        el.appendChild(labelEl);
        container.appendChild(el);
        return {
          update: apply,
          unmount: () => el.remove(),
        };
      },
    };

    const resolveGame = (id: string | undefined): PortalGameEntry | null =>
      id === 'second-game' ? secondGameEntry : getPortalGame(id);

    render(
      <MemoryRouter initialEntries={['/games/reference-duel']}>
        <AuthProvider fetchImpl={createGuestFetchMock()}>
          <div>
            <Link to="/games/second-game" data-testid="switch-to-second-game">
              Go Second
            </Link>
            <Link to="/games/reference-duel" data-testid="switch-to-ref-duel">
              Go Ref Duel
            </Link>
            <Routes>
              <Route
                path="/games/:gameId"
                element={
                  <GameRoute
                    games={[getPortalGame('reference-duel')!, secondGameEntry]}
                    storage={storage}
                    packRefreshKey={0}
                    onPackChanged={vi.fn()}
                    resolveGame={resolveGame}
                  />
                }
              />
            </Routes>
          </div>
        </AuthProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('game-active-pack-badge')).toHaveTextContent(
        'mock-reference-duel-artwork-only',
      );
    });

    await user.click(screen.getByTestId('switch-to-second-game'));
    expect(screen.getByTestId('second-game-app')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByTestId('second-game-pack')).toHaveTextContent('mock-second-game-artwork-only');
    });
    expect(screen.getByTestId('second-game-label')).toHaveTextContent('[MOCK] 二号桌游圣物');

    await user.click(screen.getByTestId('switch-to-ref-duel'));
    await waitFor(() => {
      expect(screen.getByTestId('game-active-pack-badge')).toHaveTextContent(
        'mock-reference-duel-artwork-only',
      );
    });
  });

  it('PrototypeRoute mounts once without redundant immediate update() and updates in place on context changes', async () => {
    let mountCount = 0;
    let updateCount = 0;
    let unmountCount = 0;

    const protoSlots = validateSlotsManifest({
      gameId: 'proto-guard-game',
      schemaVersion: 1,
      defaultStrings: { TOKEN_A: '初始标记' },
      slots: [
        {
          slotId: 'TOKEN_A',
          assetType: 'token',
          aspectRatio: 1,
          allowedRenderModes: ['artwork-only'],
          placeholder: { label: '初始标记', colorGroup: 'amber', symbol: 'TA' },
        },
      ],
    });

    const mountPrototype = vi.fn((container: HTMLElement, initialCtx) => {
      mountCount += 1;
      const el = document.createElement('div');
      el.setAttribute('data-testid', 'proto-guard-node');
      el.textContent = initialCtx.stringResolver.resolve('TOKEN_A');
      container.appendChild(el);
      return {
        update(nextCtx: typeof initialCtx) {
          updateCount += 1;
          el.textContent = nextCtx.stringResolver.resolve('TOKEN_A');
        },
        unmount() {
          unmountCount += 1;
          el.remove();
        },
      };
    });

    const baseGame: PortalGameEntry = {
      gameId: 'proto-guard-game',
      title: '原型守卫测试',
      subtitle: '挂载守卫测试',
      playerRange: '2 人',
      rendererKind: 'spatial-dom',
      slots: protoSlots,
      mountPrototype,
      mountSlotPreview: mountReferenceDuelSlotPreview,
      mountApp: vi.fn(),
    };

    const { rerender, unmount } = render(
      <MemoryRouter initialEntries={['/prototype/proto-guard-game']}>
        <Routes>
          <Route path="/prototype/:gameId" element={<PrototypeRoute games={[baseGame]} />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.getByTestId('proto-guard-node')).toHaveTextContent('初始标记');
    expect(mountCount).toBe(1);
    expect(updateCount).toBe(0);
    expect(unmountCount).toBe(0);

    // Rerendering with equivalent game snapshot should not trigger redundant update
    rerender(
      <MemoryRouter initialEntries={['/prototype/proto-guard-game']}>
        <Routes>
          <Route path="/prototype/:gameId" element={<PrototypeRoute games={[baseGame]} />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(mountCount).toBe(1);
    expect(updateCount).toBe(0);

    // Updating slots triggers handle.update() in place without remounting
    const updatedGame: PortalGameEntry = {
      ...baseGame,
      slots: validateSlotsManifest({
        ...protoSlots,
        defaultStrings: { TOKEN_A: '更新标记' },
      }),
    };
    rerender(
      <MemoryRouter initialEntries={['/prototype/proto-guard-game']}>
        <Routes>
          <Route path="/prototype/:gameId" element={<PrototypeRoute games={[updatedGame]} />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(mountCount).toBe(1);
    expect(updateCount).toBe(1);
    expect(screen.getByTestId('proto-guard-node')).toHaveTextContent('更新标记');

    unmount();
    expect(unmountCount).toBe(1);
  });

  it('provides ctx.diagnostics and gated playtestScenarioId to zero-React games and registers reference-duel scenarios', async () => {
    const storage = createMemoryPackStorage();
    const dummySlots = validateSlotsManifest({
      gameId: 'scenario-probe',
      schemaVersion: 1,
      defaultStrings: { TOKEN_X: '剧本探针' },
      slots: [
        {
          slotId: 'TOKEN_X',
          assetType: 'token',
          aspectRatio: 1,
          allowedRenderModes: ['artwork-only'],
          placeholder: { label: '探针', colorGroup: 'sky', symbol: 'SP' },
        },
      ],
    });

    const createProbeGame = (tracker: {
      mountCount: number;
      updateCount: number;
      initialCtx: GameHostContext | null;
      latestCtx: GameHostContext | null;
    }): FrameworkAgnosticGameAdapter => ({
      gameId: 'scenario-probe',
      title: '剧本门控探针',
      subtitle: '零 React 剧本门控测试',
      playerRange: '2 人',
      rendererKind: 'canvas-2d',
      slots: dummySlots,
      playtestScenarios: [
        {
          scenarioId: 'pre-endgame-lethal',
          family: 'seeded-fast-forward',
          title: '残血斩杀终局前一步',
          description: '探针剧本',
        },
      ],
      mountApp(container: HTMLElement, initialCtx: GameHostContext) {
        tracker.mountCount += 1;
        tracker.initialCtx = initialCtx;
        tracker.latestCtx = initialCtx;

        const el = document.createElement('div');
        el.setAttribute('data-testid', 'probe-game-root');
        const renderText = (ctx: GameHostContext): void => {
          el.setAttribute('data-session-id', ctx.diagnostics?.clientSessionId ?? '');
          el.setAttribute('data-scenario-id', ctx.playtestScenarioId ?? '');
        };
        renderText(initialCtx);
        container.appendChild(el);
        return {
          update(nextCtx: GameHostContext) {
            tracker.updateCount += 1;
            tracker.latestCtx = nextCtx;
            renderText(nextCtx);
          },
          unmount() {
            el.remove();
          },
        };
      },
      mountPrototype(container: HTMLElement) {
        const el = document.createElement('div');
        container.appendChild(el);
        return { update() {}, unmount: () => el.remove() };
      },
      mountSlotPreview(container: HTMLElement, ctx) {
        return mountReferenceDuelSlotPreview(container, ctx);
      },
    });

    // 1. Loopback solo + whitelisted ?scenario= mounts synchronously with scenarioId and diagnostics
    const loopbackTracker = {
      mountCount: 0,
      updateCount: 0,
      initialCtx: null as GameHostContext | null,
      latestCtx: null as GameHostContext | null,
    };
    const loopbackProbe = createProbeGame(loopbackTracker);

    render(
      <App
        games={[loopbackProbe]}
        storage={storage}
        fetchImpl={createGuestFetchMock()}
        hostname="127.0.0.1"
        initialEntries={['/games/scenario-probe?scenario=pre-endgame-lethal']}
      />,
    );

    const probeNode = screen.getByTestId('probe-game-root');
    expect(probeNode.getAttribute('data-session-id')).toMatch(/^cs_/);
    expect(probeNode.getAttribute('data-scenario-id')).toBe('pre-endgame-lethal');
    expect(loopbackTracker.mountCount).toBe(1);
    expect(loopbackTracker.initialCtx?.diagnostics?.clientSessionId).toMatch(/^cs_/);
    expect(loopbackTracker.initialCtx?.playtestScenarioId).toBe('pre-endgame-lethal');
    cleanup();

    // 2. Online mode ignores ?scenario= even on loopback and tags active gameId/roomCode on diagnostics context
    const onlineTracker = {
      mountCount: 0,
      updateCount: 0,
      initialCtx: null as GameHostContext | null,
      latestCtx: null as GameHostContext | null,
    };
    const onlineProbe = createProbeGame(onlineTracker);
    render(
      <App
        games={[onlineProbe]}
        storage={storage}
        fetchImpl={createGuestFetchMock()}
        hostname="127.0.0.1"
        initialEntries={['/games/scenario-probe?mode=online&room=AB12CD&scenario=pre-endgame-lethal']}
      />,
    );
    expect(screen.getByTestId('probe-game-root').getAttribute('data-scenario-id')).toBe('');
    expect(onlineTracker.initialCtx?.playtestScenarioId).toBeUndefined();
    expect(onlineTracker.initialCtx?.diagnostics?.clientSessionId).toMatch(/^cs_/);
    onlineTracker.initialCtx?.diagnostics?.record({
      level: 'info',
      source: 'game',
      event: 'probe.online',
      message: 'online check',
    });
    const onlineLogs = onlineTracker.initialCtx?.diagnostics?.getRecentLogs() ?? [];
    expect(onlineLogs[onlineLogs.length - 1]).toMatchObject({
      gameId: 'scenario-probe',
      roomCode: 'AB12CD',
    });
    cleanup();

    // 2b. Non-whitelisted ?scenario= is ignored even in loopback solo mode
    const bogusTracker = {
      mountCount: 0,
      updateCount: 0,
      initialCtx: null as GameHostContext | null,
      latestCtx: null as GameHostContext | null,
    };
    render(
      <App
        games={[createProbeGame(bogusTracker)]}
        storage={storage}
        fetchImpl={createGuestFetchMock()}
        hostname="127.0.0.1"
        initialEntries={['/games/scenario-probe?scenario=not-in-whitelist']}
      />,
    );
    expect(screen.getByTestId('probe-game-root').getAttribute('data-scenario-id')).toBe('');
    expect(bogusTracker.initialCtx?.playtestScenarioId).toBeUndefined();
    cleanup();

    // 3. Non-loopback remote hostname with /health playtestScenariosEnabled: false ignores ?scenario=
    const remoteDisabledFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/api/auth/me')) {
        return new Response(JSON.stringify({ user: null }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/health')) {
        return new Response(JSON.stringify({ ok: true, playtestScenariosEnabled: false }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ code: 'NOT_FOUND' }), { status: 404 });
    }) as unknown as typeof fetch;

    const remoteDisabledTracker = {
      mountCount: 0,
      updateCount: 0,
      initialCtx: null as GameHostContext | null,
      latestCtx: null as GameHostContext | null,
    };
    render(
      <App
        games={[createProbeGame(remoteDisabledTracker)]}
        storage={storage}
        fetchImpl={remoteDisabledFetch}
        hostname="play.example.com"
        initialEntries={['/games/scenario-probe?scenario=pre-endgame-lethal']}
      />,
    );
    await waitFor(() => {
      expect(remoteDisabledFetch).toHaveBeenCalledWith(
        '/health',
        expect.objectContaining({ method: 'GET' }),
      );
    });
    expect(screen.getByTestId('probe-game-root').getAttribute('data-scenario-id')).toBe('');
    expect(remoteDisabledTracker.latestCtx?.playtestScenarioId).toBeUndefined();
    cleanup();

    // 4. Non-loopback remote hostname with /health playtestScenariosEnabled: true forwards scenario via update() without remount
    const remoteEnabledFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/api/auth/me')) {
        return new Response(JSON.stringify({ user: null }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/health')) {
        return new Response(JSON.stringify({ ok: true, playtestScenariosEnabled: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ code: 'NOT_FOUND' }), { status: 404 });
    }) as unknown as typeof fetch;

    const remoteEnabledTracker = {
      mountCount: 0,
      updateCount: 0,
      initialCtx: null as GameHostContext | null,
      latestCtx: null as GameHostContext | null,
    };
    render(
      <App
        games={[createProbeGame(remoteEnabledTracker)]}
        storage={storage}
        fetchImpl={remoteEnabledFetch}
        hostname="play.example.com"
        initialEntries={['/games/scenario-probe?scenario=pre-endgame-lethal']}
      />,
    );
    await waitFor(() => {
      expect(screen.getByTestId('probe-game-root').getAttribute('data-scenario-id')).toBe(
        'pre-endgame-lethal',
      );
    });
    expect(remoteEnabledTracker.mountCount).toBe(1);
    cleanup();

    // 5. PORTAL_GAMES registers reference-duel playtestScenarios and GameRoute loads scenario badge on loopback
    const refDuelGame = getPortalGame('reference-duel');
    expect(refDuelGame?.playtestScenarios?.map((s) => s.scenarioId)).toEqual([
      'natural-full-game',
      'all-cards-and-zones',
      'deck-reshuffle-boundary',
      'pre-endgame-lethal',
    ]);

    render(
      <App
        storage={storage}
        fetchImpl={createGuestFetchMock()}
        hostname="127.0.0.1"
        initialEntries={['/games/reference-duel?scenario=pre-endgame-lethal']}
      />,
    );
    await waitFor(() => {
      expect(screen.getByTestId('game-scenario-badge')).toHaveTextContent('残血斩杀终局前一步');
    });
  });

  it('skips /api/local-packs/* requests on ShelfPage and GameRoute for guests or unconfigured localPacksDir and fetches once configured', async () => {
    const user = userEvent.setup();
    const mocks = await generateMockPacks(REFERENCE_DUEL_SLOTS);
    const localPackUrls: string[] = [];

    let sessionUser: {
      id: string;
      username: string;
      nickname: string;
      localPacksDir: string | null;
      activePacks: Record<string, string>;
    } | null = null;

    const remoteFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/api/local-packs/')) {
        localPackUrls.push(url);
      }
      if (url.endsWith('/api/auth/me')) {
        return new Response(JSON.stringify({ user: sessionUser }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/api/profile')) {
        const bodyText = typeof init?.body === 'string' ? init.body : '';
        const payload = bodyText ? (JSON.parse(bodyText) as Record<string, unknown>) : {};
        if (sessionUser && typeof payload.localPacksDir === 'string') {
          sessionUser = { ...sessionUser, localPacksDir: payload.localPacksDir };
        }
        return new Response(JSON.stringify({ user: sessionUser }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/api/local-packs/reference-duel')) {
        return new Response(
          JSON.stringify({
            packs: [
              {
                packId: 'mock-reference-duel-artwork-only',
                gameId: 'reference-duel',
                schemaVersion: 1,
                name: 'Mock Artwork-Only (reference-duel)',
                version: '1.0.0',
                defaultRenderMode: 'artwork-only',
                slotCount: REFERENCE_DUEL_SLOTS.slots.length,
                active: true,
              },
            ],
            activePackId: 'mock-reference-duel-artwork-only',
            localPacksDir: sessionUser?.localPacksDir ?? null,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/api/local-packs/reference-duel/active')) {
        const copy = new Uint8Array(mocks.artworkOnly.byteLength);
        copy.set(mocks.artworkOnly);
        return new Response(copy, {
          status: 200,
          headers: {
            'Content-Type': 'application/octet-stream',
            'X-Tgp-Schema-Version': '1',
          },
        });
      }
      return new Response(JSON.stringify({ code: 'NOT_FOUND', message: 'Not Found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as unknown as typeof fetch;

    // 1. Guest visiting / and /games/reference-duel with default storage -> ZERO /api/local-packs/* requests
    render(<App fetchImpl={remoteFetch} initialEntries={['/']} />);
    await waitFor(() => {
      expect(remoteFetch).toHaveBeenCalledWith('/api/auth/me', expect.anything());
    });
    expect(screen.getByTestId('shelf-active-pack-reference-duel')).toHaveTextContent('占位模式');
    expect(localPackUrls).toEqual([]);

    await user.click(screen.getByTestId('shelf-play-solo-reference-duel'));
    expect(screen.getByTestId('reference-duel-app')).toBeInTheDocument();
    expect(screen.getByTestId('game-active-pack-badge')).toHaveTextContent(/占位/);
    expect(localPackUrls).toEqual([]);
    cleanup();

    // 2. Logged-in user with localPacksDir: null visiting / -> ZERO /api/local-packs/* requests
    sessionUser = {
      id: 'u-nolocal',
      username: 'nolocal',
      nickname: '无目录测试员',
      localPacksDir: null,
      activePacks: {},
    };
    render(<App fetchImpl={remoteFetch} initialEntries={['/']} />);
    await waitFor(() => {
      expect(screen.getByTestId('auth-user-badge')).toHaveTextContent('无目录测试员');
    });
    expect(screen.getByTestId('shelf-active-pack-reference-duel')).toHaveTextContent('占位模式');
    expect(localPackUrls).toEqual([]);
    cleanup();

    // 3. Logged-in user with localPacksDir: null visiting /games/reference-duel -> ZERO /api/local-packs/* requests
    //    Then configuring localPacksDir inside modal immediately triggers /api/local-packs/reference-duel/active!
    render(<App fetchImpl={remoteFetch} initialEntries={['/games/reference-duel']} />);
    await waitFor(() => {
      expect(screen.getByTestId('reference-duel-app')).toBeInTheDocument();
    });
    expect(localPackUrls).toEqual([]);

    await user.click(screen.getByTestId('game-open-asset-manager'));
    await waitFor(() => {
      expect(screen.getByTestId('am-local-dir-input')).toBeInTheDocument();
    });
    expect(localPackUrls).toEqual([]);

    await user.type(screen.getByTestId('am-local-dir-input'), '/tmp/configured-packs');
    await user.click(screen.getByTestId('am-local-dir-save'));

    await waitFor(() => {
      expect(localPackUrls).toContain('/api/local-packs/reference-duel/active');
      expect(screen.getByTestId('game-active-pack-badge')).toHaveTextContent(
        'mock-reference-duel-artwork-only',
      );
    });
    cleanup();

    // 4. Configured localPacksDir on ShelfPage fetches /api/local-packs/reference-duel and displays active pack name
    localPackUrls.length = 0;
    render(<App fetchImpl={remoteFetch} initialEntries={['/']} />);
    await waitFor(() => {
      expect(localPackUrls).toContain('/api/local-packs/reference-duel');
      expect(screen.getByTestId('shelf-active-pack-reference-duel')).toHaveTextContent(
        'Mock Artwork-Only (reference-duel)',
      );
    });
  });

  it('uses bounded independent scroll panes for both in-game asset manager modal and standalone /asset-manager route', async () => {
    const user = userEvent.setup();
    const storage = createMemoryPackStorage();
    const guestFetch = createGuestFetchMock();

    render(
      <App
        storage={storage}
        fetchImpl={guestFetch}
        initialEntries={['/games/reference-duel']}
      />,
    );

    await user.click(screen.getByTestId('game-open-asset-manager'));
    const dialog = screen.getByTestId('game-asset-manager-dialog');
    expect(dialog.className).toContain('h-[92vh]');
    expect(dialog.className).toContain('overflow-hidden');
    expect(dialog.className).not.toContain('overflow-auto');
    expect(screen.getByTestId('am-slot-list-scroll').style.overflowY).toBe('auto');
    expect(screen.getByTestId('am-detail-pane').style.overflowY).toBe('auto');
    cleanup();

    render(
      <App
        storage={storage}
        fetchImpl={guestFetch}
        initialEntries={['/']}
      />,
    );
    expect(screen.getByTestId('portal-shelf')).toBeInTheDocument();

    // Navigate client-side from / -> /asset-manager -> / (verifies unconditional useMatch hooks, no React #300)
    await user.click(screen.getByTestId('nav-asset-manager'));
    expect(screen.getByTestId('am-slot-list-scroll').style.overflowY).toBe('auto');
    expect(screen.getByTestId('am-detail-pane').style.overflowY).toBe('auto');

    await user.click(screen.getByTestId('nav-shelf'));
    expect(screen.getByTestId('portal-shelf')).toBeInTheDocument();
  });
});
