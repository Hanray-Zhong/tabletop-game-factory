import React from 'react';
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  createAssetResolver,
  createStringResolver,
  decodeAndVerifyTgpPack,
  generateMockPacks,
  type AssetResolver,
  type ClientDiagnosticsHandle,
  type GameHostContext,
  type HostDiagnosticLogEntry,
} from '@factory/asset-kit';
import {
  verifyReplay,
  type DiagnosticsBundle,
  type ReplaySnapshot,
} from '@factory/core';
import { REFERENCE_DUEL_SLOTS } from '@game/reference-duel-assets';
import {
  referenceDuelDefinition,
  type ReferenceDuelAction,
} from '@game/reference-duel-rules';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CardInspector,
  ReferenceDuelApp,
  RulesDrawer,
  computeStageLayout,
  mountReferenceDuelApp,
} from '../src/index.js';
import { drawCardOnCanvas, wrapCanvasText } from '../src/stage/stage-draw-primitives.js';
import { StageEffectsManager } from '../src/stage/stage-effects.js';

const activeResolvers: AssetResolver[] = [];

function trackResolver(resolver: AssetResolver): AssetResolver {
  activeResolvers.push(resolver);
  return resolver;
}

class MockWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: MockWebSocket[] = [];

  readonly url: string;
  readyState = MockWebSocket.CONNECTING;
  sent: string[] = [];
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    MockWebSocket.instances.push(this);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.(new Event('close') as CloseEvent);
  }

  simulateOpen(): void {
    this.readyState = MockWebSocket.OPEN;
    this.onopen?.(new Event('open'));
  }

  simulateServerMessage(payload: unknown): void {
    this.onmessage?.({ data: JSON.stringify(payload) } as MessageEvent);
  }
}

function createHostContext(overrides: Partial<GameHostContext> = {}): GameHostContext {
  const assetResolver =
    overrides.assetResolver ?? trackResolver(createAssetResolver(REFERENCE_DUEL_SLOTS, null));
  const stringResolver =
    overrides.stringResolver ?? createStringResolver(REFERENCE_DUEL_SLOTS.defaultStrings);
  return {
    gameId: 'reference-duel',
    mode: 'solo',
    wsUrl: 'ws://127.0.0.1:3001/ws',
    assetResolver,
    stringResolver,
    activePackMeta: assetResolver.getActivePackMeta(),
    onExitToShelf: vi.fn(),
    onOpenAssetManager: vi.fn(),
    onRoomCodeChange: vi.fn(),
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  while (activeResolvers.length > 0) {
    activeResolvers.pop()?.dispose();
  }
  MockWebSocket.instances = [];
  sessionStorage.clear();
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('@game/reference-duel-app 1B Canvas Stage & Hot-Update Mount', () => {
  it('mounts via mountReferenceDuelApp with full-viewport Canvas stage, zh-CN HUD, and bot turn loop', async () => {
    const user = userEvent.setup();
    const container = document.createElement('div');
    document.body.appendChild(container);
    const onExitToShelf = vi.fn();
    const onOpenAssetManager = vi.fn();
    const ctx = createHostContext({ onExitToShelf, onOpenAssetManager });

    let handle!: ReturnType<typeof mountReferenceDuelApp>;
    await act(async () => {
      handle = mountReferenceDuelApp(container, ctx);
    });

    try {
      const rootEl = screen.getByTestId('reference-duel-app');
      expect(rootEl.className).toMatch(/w-screen/);
      expect(rootEl.className).toMatch(/h-screen/);
      expect(rootEl.className).toMatch(/overflow-hidden/);

      expect(screen.getByTestId('game-stage-canvas').tagName.toLowerCase()).toBe('canvas');
      expect(screen.getByTestId('game-exit-shelf')).toHaveTextContent('返回货架');
      expect(screen.getByTestId('toggle-rules-drawer')).toHaveTextContent('规则');
      expect(screen.getByTestId('game-open-asset-manager')).toHaveTextContent('资源');
      expect(screen.getByTestId('export-replay-btn')).toHaveTextContent('回放');
      expect(screen.getByTestId('game-active-pack-badge')).toHaveTextContent(/占位/);

      // Ensure zero leftover English UI chrome
      const visibleText = rootEl.textContent ?? '';
      expect(visibleText).not.toMatch(
        /Roll Die|End Main Phase|Solo vs Bot|Online Match|Manage Resource Pack|Export Bug Replay/,
      );

      await user.click(screen.getByTestId('game-exit-shelf'));
      expect(onExitToShelf).toHaveBeenCalledTimes(1);

      await user.click(screen.getByTestId('game-open-asset-manager'));
      expect(onOpenAssetManager).toHaveBeenCalledTimes(1);

      expect(screen.getByTestId('game-phase')).toHaveAttribute('data-phase', 'ROLL');
      expect(screen.getByTestId('game-active-player')).toHaveTextContent('p1');
      expect(screen.getByTestId('game-viewer-id')).toHaveTextContent('p1');
      expect(screen.getByTestId('game-roll-btn')).toBeEnabled();
      expect(screen.getByTestId('game-end-main-btn')).toBeDisabled();

      await user.click(screen.getByTestId('game-roll-btn'));
      expect(screen.getByTestId('game-phase')).toHaveAttribute('data-phase', 'MAIN');
      expect(screen.getByTestId('game-end-main-btn')).toBeEnabled();

      await user.click(screen.getByTestId('game-end-main-btn'));
      await waitFor(() => {
        expect(screen.getByTestId('game-active-player')).toHaveTextContent('p1');
        expect(screen.getByTestId('game-phase')).toHaveAttribute('data-phase', 'ROLL');
        expect(screen.getByTestId('game-phase')).toHaveTextContent(/第\s*2/);
      });
    } finally {
      await act(async () => {
        handle.unmount();
      });
      container.remove();
    }
  });

  it('preserves live solo MAIN phase & hand on handle.update() pack hot-swap (Review Focus #2)', async () => {
    const user = userEvent.setup();
    const mocks = await generateMockPacks(REFERENCE_DUEL_SLOTS);
    const artworkPack = await decodeAndVerifyTgpPack(mocks.artworkOnly, 'reference-duel', 1);
    const fullCardPack = await decodeAndVerifyTgpPack(mocks.fullCard, 'reference-duel', 1);

    const placeholderResolver = trackResolver(createAssetResolver(REFERENCE_DUEL_SLOTS, null));
    const artworkResolver = trackResolver(createAssetResolver(REFERENCE_DUEL_SLOTS, artworkPack));
    const fullCardResolver = trackResolver(createAssetResolver(REFERENCE_DUEL_SLOTS, fullCardPack));

    const placeholderStrings = createStringResolver(REFERENCE_DUEL_SLOTS.defaultStrings);
    const artworkStrings = createStringResolver(
      REFERENCE_DUEL_SLOTS.defaultStrings,
      artworkPack.strings,
    );
    const fullCardStrings = createStringResolver(
      REFERENCE_DUEL_SLOTS.defaultStrings,
      fullCardPack.strings,
    );

    const container = document.createElement('div');
    document.body.appendChild(container);
    const ctx = createHostContext({
      assetResolver: placeholderResolver,
      stringResolver: placeholderStrings,
    });

    let handle!: ReturnType<typeof mountReferenceDuelApp>;
    await act(async () => {
      handle = mountReferenceDuelApp(container, ctx);
    });

    try {
      await user.click(screen.getByTestId('game-roll-btn'));
      expect(screen.getByTestId('game-phase')).toHaveAttribute('data-phase', 'MAIN');

      const handIdsBefore = screen
        .getAllByTestId(/^game-hand-card-/)
        .map((el) => el.getAttribute('data-instance-id'));
      expect(handIdsBefore.length).toBe(3);

      // Hot-swap to artwork-only pack without resetting state
      await act(async () => {
        handle.update({
          ...ctx,
          assetResolver: artworkResolver,
          stringResolver: artworkStrings,
          activePackMeta: artworkResolver.getActivePackMeta(),
        });
      });

      expect(screen.getByTestId('game-phase')).toHaveAttribute('data-phase', 'MAIN');
      expect(screen.getByTestId('game-active-pack-badge')).toHaveTextContent(
        artworkPack.manifest.packId,
      );
      expect(screen.getAllByTestId('card-artwork-img').length).toBeGreaterThanOrEqual(1);
      expect(
        screen.getAllByTestId(/^game-hand-card-/).map((el) => el.getAttribute('data-instance-id')),
      ).toEqual(handIdsBefore);

      // Hot-swap again to full-card pack
      await act(async () => {
        handle.update({
          ...ctx,
          assetResolver: fullCardResolver,
          stringResolver: fullCardStrings,
          activePackMeta: fullCardResolver.getActivePackMeta(),
        });
      });

      expect(screen.getByTestId('game-phase')).toHaveAttribute('data-phase', 'MAIN');
      expect(screen.getByTestId('game-active-pack-badge')).toHaveTextContent(
        fullCardPack.manifest.packId,
      );
      expect(screen.getAllByTestId('card-full-img').length).toBeGreaterThanOrEqual(1);
      expect(screen.queryByTestId('card-overlay-title')).toBeNull();
      expect(
        screen.getAllByTestId(/^game-hand-card-/).map((el) => el.getAttribute('data-instance-id')),
      ).toEqual(handIdsBefore);
    } finally {
      await act(async () => {
        handle.unmount();
      });
      container.remove();
    }
  });

  it('enforces full-card zero-ghosting while exposing Chinese aria-label and CardInspector (Review Focus #5)', async () => {
    const user = userEvent.setup();
    const mocks = await generateMockPacks(REFERENCE_DUEL_SLOTS);
    const decoded = await decodeAndVerifyTgpPack(mocks.fullCard, 'reference-duel', 1);
    const customStrings = {
      ...decoded.strings,
      CARD_01: '烈焰突刺 <3>',
      CARD_02: '晶盾壁垒',
      CARD_03: '聚能核心',
      CARD_04: '前锋炮台',
      CARD_05: '后勤枢纽',
      CARD_06: '战术补给',
      ICON_ATK: '强袭',
    };
    const assetResolver = trackResolver(createAssetResolver(REFERENCE_DUEL_SLOTS, decoded));
    const stringResolver = createStringResolver(
      REFERENCE_DUEL_SLOTS.defaultStrings,
      customStrings,
    );

    render(
      <ReferenceDuelApp
        mode="solo"
        initialSeed="full-card-seed"
        assetResolver={assetResolver}
        stringResolver={stringResolver}
        onOpenAssetManager={vi.fn()}
      />,
    );

    // Zero overlaid card title/artwork-img in full-card mode
    expect(screen.queryByTestId('card-overlay-title')).toBeNull();
    expect(screen.queryByTestId('card-artwork-img')).toBeNull();

    const fullImages = screen.getAllByTestId('card-full-img');
    expect(fullImages.length).toBeGreaterThanOrEqual(1);

    const handCards = screen.getAllByTestId(/^game-hand-card-/);
    for (const faceNode of handCards) {
      expect(faceNode.getAttribute('data-render-mode')).toBe('full-card');
      expect(faceNode.textContent?.trim()).toBe('');
      const ariaLabel = faceNode.getAttribute('aria-label') ?? '';
      expect(ariaLabel).toContain('费用');
      expect(ariaLabel).not.toMatch(/\{\{[A-Z0-9_]+\}\}/);
    }

    // Inspect first card -> CardInspector shows full Chinese title, cost, zones, and XSS-safe text
    expect(screen.queryByTestId('card-inspector')).toBeNull();
    const firstInstanceId = handCards[0]!.getAttribute('data-instance-id')!;
    await user.click(screen.getByTestId(`card-inspect-btn-${firstInstanceId}`));

    const inspector = screen.getByTestId('card-inspector');
    expect(inspector).toBeInTheDocument();
    expect(inspector).toHaveTextContent(/费用/);
    expect(inspector).toHaveTextContent(/可部署区域/);
    expect(inspector.textContent).not.toMatch(/Cost:|Allowed Zones:|Deal 3|Gain \+2/);

    // Also verify XSS safety in CardInspector directly
    cleanup();
    const xssStrings = createStringResolver(
      { ...REFERENCE_DUEL_SLOTS.defaultStrings, ICON_ATK: '<b>ATK</b>' },
      { CARD_01: '<script>window.__xss=1</script>火焰 & "寒冰"' },
    );
    const { container } = render(
      <CardInspector
        card={{ instanceId: 'p1-CARD_01-1', cardId: 'CARD_01' }}
        assetResolver={assetResolver}
        stringResolver={xssStrings}
        onClose={vi.fn()}
      />,
    );
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('b')).toBeNull();
    expect(screen.getByTestId('card-inspector')).toHaveTextContent(
      '<script>window.__xss=1</script>火焰 & "寒冰"',
    );
    expect(screen.getByTestId('card-inspector')).toHaveTextContent('对对手造成 3 点<b>ATK</b>');
    expect(container.innerHTML).not.toContain('&amp;lt;');
  });

  it('plays cards via click-select -> click-zone and pointer drag -> drop-on-zone under React.StrictMode and verifies replay', async () => {
    const user = userEvent.setup();
    const assetResolver = trackResolver(createAssetResolver(REFERENCE_DUEL_SLOTS, null));
    const stringResolver = createStringResolver(REFERENCE_DUEL_SLOTS.defaultStrings);

    render(
      <React.StrictMode>
        <ReferenceDuelApp
          mode="solo"
          initialSeed="strict-solo-replay"
          assetResolver={assetResolver}
          stringResolver={stringResolver}
          onOpenAssetManager={vi.fn()}
        />
      </React.StrictMode>,
    );

    await user.click(screen.getByTestId('game-roll-btn'));
    expect(screen.getByTestId('game-phase')).toHaveAttribute('data-phase', 'MAIN');

    // Path 1: Click-select a hand card -> click highlighted legal zone
    const initialCards = screen.getAllByTestId(/^game-hand-card-/);
    expect(initialCards.length).toBe(3);
    const firstCard = initialCards[0]!;
    const firstId = firstCard.getAttribute('data-instance-id')!;
    const firstSlotId = firstCard.getAttribute('data-slot-id')!;
    const targetZoneTestId =
      firstSlotId === 'CARD_05' ? 'game-zone-reserve' : 'game-zone-frontline';

    await user.click(firstCard);
    expect(screen.getByTestId(targetZoneTestId)).toHaveAttribute('data-drop-legal', 'true');
    await user.click(screen.getByTestId(targetZoneTestId));

    await waitFor(() => {
      expect(screen.queryByTestId(`game-hand-card-${firstId}`)).toBeNull();
    });

    // Path 2: Pointer drag second playable card onto legal drop zone (if any affordable card remains)
    const remainingCards = screen.getAllByTestId(/^game-hand-card-/);
    const playableSecond = remainingCards.find(
      (el) => el.getAttribute('aria-disabled') !== 'true',
    );
    if (playableSecond) {
      const secondId = playableSecond.getAttribute('data-instance-id')!;
      const secondSlot = playableSecond.getAttribute('data-slot-id')!;
      const dropZone = screen.getByTestId(
        secondSlot === 'CARD_05' ? 'game-zone-reserve' : 'game-zone-frontline',
      );
      fireEvent.pointerDown(playableSecond, { clientX: 500, clientY: 620, button: 0, pointerId: 1 });
      fireEvent.pointerMove(dropZone, { clientX: 420, clientY: 360, pointerId: 1 });
      fireEvent.pointerUp(dropZone, { clientX: 420, clientY: 360, pointerId: 1 });

      await waitFor(() => {
        expect(screen.queryByTestId(`game-hand-card-${secondId}`)).toBeNull();
      });
    }

    // End turn -> bot plays -> Round 2 ROLL
    await user.click(screen.getByTestId('game-end-main-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('game-active-player')).toHaveTextContent('p1');
      expect(screen.getByTestId('game-phase')).toHaveAttribute('data-phase', 'ROLL');
      expect(screen.getByTestId('game-phase')).toHaveTextContent(/第\s*2/);
    });

    await user.click(screen.getByTestId('export-replay-btn'));
    const rawJson = screen.getByTestId('replay-json-output').textContent ?? '';
    expect(rawJson).not.toContain('data:');

    const snapshot = JSON.parse(rawJson) as ReplaySnapshot<ReferenceDuelAction>;
    expect(verifyReplay(referenceDuelDefinition, snapshot).ok).toBe(true);
    expect(
      snapshot.actionLog.filter((entry) => entry.actorId === 'p1' && entry.action.type === 'PLAY_CARD'),
    ).toHaveLength(playableSecond ? 2 : 1);
  });

  it('handles partial50 fallback, zh-CN RulesDrawer missing keys, and StringResolver token overrides', async () => {
    const user = userEvent.setup();
    const mocks = await generateMockPacks(REFERENCE_DUEL_SLOTS);
    const partialPack = await decodeAndVerifyTgpPack(mocks.partial50, 'reference-duel', 1);
    const assetResolver = trackResolver(createAssetResolver(REFERENCE_DUEL_SLOTS, partialPack));
    const stringResolver = createStringResolver(REFERENCE_DUEL_SLOTS.defaultStrings, {
      ...partialPack.strings,
      TOKEN_RES: '晶核',
      TOKEN_SHD: '壁垒',
    });

    render(
      <ReferenceDuelApp
        mode="solo"
        assetResolver={assetResolver}
        stringResolver={stringResolver}
        onOpenAssetManager={vi.fn()}
      />,
    );

    expect(screen.getByTestId('game-active-pack-badge')).toHaveTextContent(
      partialPack.manifest.packId,
    );
    expect(screen.getByTestId('game-draw-btn')).toHaveTextContent('摸牌（1 晶核）');

    await user.click(screen.getByTestId('toggle-rules-drawer'));
    const drawer = screen.getByTestId('rules-drawer');
    expect(drawer).toHaveTextContent('R-SETUP-01');
    expect(drawer).toHaveTextContent('晶核');

    cleanup();
    const emptyStrings = createStringResolver({});
    render(<RulesDrawer stringResolver={emptyStrings} />);
    await user.click(screen.getByTestId('toggle-rules-drawer'));
    expect(screen.getByTestId('rules-drawer')).toHaveTextContent('[GAME_TITLE]');
  });

  it('reconnects online seat from sessionStorage tgp:seat:reference-duel:<roomCode>, preserves WS on update(), and handles disconnect/outcome', async () => {
    const user = userEvent.setup();
    const originalWs = globalThis.WebSocket;
    Object.defineProperty(globalThis, 'WebSocket', {
      value: MockWebSocket,
      configurable: true,
    });

    try {
      sessionStorage.setItem(
        'tgp:seat:reference-duel:AB12CD',
        JSON.stringify({
          roomCode: 'AB12CD',
          playerId: 'p1',
          seatToken: 'secret-seat-token-1',
          nickname: '甲方棋手',
        }),
      );

      const assetResolver = trackResolver(createAssetResolver(REFERENCE_DUEL_SLOTS, null));
      const stringResolver = createStringResolver(REFERENCE_DUEL_SLOTS.defaultStrings);
      const container = document.createElement('div');
      document.body.appendChild(container);
      const ctx = createHostContext({
        mode: 'online',
        roomCode: 'AB12CD',
        nickname: '甲方棋手',
        assetResolver,
        stringResolver,
      });

      let handle!: ReturnType<typeof mountReferenceDuelApp>;
      await act(async () => {
        handle = mountReferenceDuelApp(container, ctx);
      });

      expect(MockWebSocket.instances).toHaveLength(1);
      const ws = MockWebSocket.instances[0]!;
      act(() => {
        ws.simulateOpen();
      });

      expect(JSON.parse(ws.sent[0] ?? '{}')).toEqual({
        type: 'RECONNECT',
        roomCode: 'AB12CD',
        playerId: 'p1',
        seatToken: 'secret-seat-token-1',
      });

      const initialState = referenceDuelDefinition.createInitialState(
        { playerIds: ['p1', 'p2'] },
        'online-seed-1',
      );
      const p1View = referenceDuelDefinition.projectPlayerView(initialState, 'p1');
      const p1Legal = referenceDuelDefinition.getLegalActions(initialState, 'p1');

      act(() => {
        ws.simulateServerMessage({
          type: 'ROOM_JOINED',
          roomCode: 'AB12CD',
          gameId: 'reference-duel',
          playerId: 'p1',
          seatToken: 'secret-seat-token-1',
          isHost: true,
        });
        ws.simulateServerMessage({
          type: 'ROOM_STATE',
          roomCode: 'AB12CD',
          gameId: 'reference-duel',
          mode: 'online',
          status: 'PLAYING',
          seats: [
            { playerId: 'p1', nickname: '甲方棋手', isBot: false, connected: true, isHost: true },
            { playerId: 'p2', nickname: '乙方棋手', isBot: false, connected: true, isHost: false },
          ],
        });
        ws.simulateServerMessage({
          type: 'GAME_VIEW',
          roomCode: 'AB12CD',
          gameId: 'reference-duel',
          playerId: 'p1',
          view: p1View,
          legalActions: p1Legal,
          outcome: null,
        });
      });

      expect(screen.getByTestId('game-viewer-id')).toHaveTextContent('p1');
      expect(screen.getByTestId('game-room-code')).toHaveTextContent('AB12CD');
      expect(screen.getByTestId('game-online-status')).toHaveAttribute(
        'data-online-status',
        'PLAYING',
      );

      // Hot-updating packs must NOT drop or recreate the active WebSocket connection
      const mocks = await generateMockPacks(REFERENCE_DUEL_SLOTS);
      const artworkPack = await decodeAndVerifyTgpPack(mocks.artworkOnly, 'reference-duel', 1);
      const artworkResolver = trackResolver(createAssetResolver(REFERENCE_DUEL_SLOTS, artworkPack));
      await act(async () => {
        handle.update({
          ...ctx,
          assetResolver: artworkResolver,
          stringResolver: createStringResolver(
            REFERENCE_DUEL_SLOTS.defaultStrings,
            artworkPack.strings,
          ),
          activePackMeta: artworkResolver.getActivePackMeta(),
        });
      });
      expect(MockWebSocket.instances).toHaveLength(1);
      expect(ws.readyState).toBe(MockWebSocket.OPEN);

      await user.click(screen.getByTestId('game-roll-btn'));
      expect(JSON.parse(ws.sent[1] ?? '{}')).toEqual({
        type: 'DISPATCH_ACTION',
        roomCode: 'AB12CD',
        action: { type: 'ROLL_DIE' },
      });

      // Opponent disconnect state surfaced in Chinese HUD
      act(() => {
        ws.simulateServerMessage({
          type: 'ROOM_STATE',
          roomCode: 'AB12CD',
          gameId: 'reference-duel',
          mode: 'online',
          status: 'PLAYING',
          seats: [
            { playerId: 'p1', nickname: '甲方棋手', isBot: false, connected: true, isHost: true },
            { playerId: 'p2', nickname: '乙方棋手', isBot: false, connected: false, isHost: false },
          ],
        });
      });
      expect(screen.getByTestId('game-online-status')).toHaveTextContent(/掉线|离线/);

      // Outcome surfaced cleanly
      act(() => {
        ws.simulateServerMessage({
          type: 'GAME_VIEW',
          roomCode: 'AB12CD',
          gameId: 'reference-duel',
          playerId: 'p1',
          view: p1View,
          legalActions: [],
          outcome: {
            status: 'win',
            winnerId: 'p1',
            reason: '对手生命值归零',
          },
        });
      });
      expect(screen.getByTestId('game-outcome')).toHaveTextContent('对手生命值归零');

      await act(async () => {
        handle.unmount();
      });
      container.remove();
    } finally {
      Object.defineProperty(globalThis, 'WebSocket', { value: originalWs, configurable: true });
    }
  });

  it('draws onto Canvas 2D with DPR scaling, handles ResizeObserver & invalid drop toast, and cleans up RAF on unmount', async () => {
    const user = userEvent.setup();
    const fillTextCalls: string[] = [];
    const fakeGradient = { addColorStop: vi.fn() };
    const fakeCtx2d = {
      save: vi.fn(),
      restore: vi.fn(),
      clearRect: vi.fn(),
      fillRect: vi.fn(),
      beginPath: vi.fn(),
      closePath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      quadraticCurveTo: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      clip: vi.fn(),
      translate: vi.fn(),
      rotate: vi.fn(),
      scale: vi.fn(),
      setLineDash: vi.fn(),
      setTransform: vi.fn(),
      drawImage: vi.fn(),
      measureText: vi.fn((t: string) => ({ width: t.length * 8 })),
      fillText: vi.fn((text: string) => {
        fillTextCalls.push(text);
      }),
      createRadialGradient: vi.fn(() => fakeGradient),
      createLinearGradient: vi.fn(() => fakeGradient),
      fillStyle: '#000',
      strokeStyle: '#000',
      lineWidth: 1,
      font: '12px sans-serif',
      textAlign: 'left',
      textBaseline: 'top',
      globalAlpha: 1,
      shadowColor: 'transparent',
      shadowBlur: 0,
      shadowOffsetY: 0,
    };

    const getContextSpy = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockImplementation(() => fakeCtx2d as unknown as CanvasRenderingContext2D);
    const cancelRafSpy = vi.spyOn(globalThis, 'cancelAnimationFrame');
    const originalDpr = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio');
    Object.defineProperty(window, 'devicePixelRatio', { value: 2, configurable: true });

    try {
      const mocks = await generateMockPacks(REFERENCE_DUEL_SLOTS);
      const fullPack = await decodeAndVerifyTgpPack(mocks.fullCard, 'reference-duel', 1);
      const assetResolver = trackResolver(createAssetResolver(REFERENCE_DUEL_SLOTS, fullPack));
      const stringResolver = createStringResolver(
        REFERENCE_DUEL_SLOTS.defaultStrings,
        { ...fullPack.strings, CARD_04: '绝对禁区哨兵' },
      );

      // Find a seed whose p1 opening hand includes CARD_04 so we can test invalid drop onto ZONE_RESERVE
      let seedWithCard04 = 'strict-solo-replay';
      for (let i = 0; i < 40; i += 1) {
        const candidate = `card04-seed-${i}`;
        const st = referenceDuelDefinition.createInitialState({ playerIds: ['p1', 'p2'] }, candidate);
        if (st.players.p1!.hand.some((c) => c.cardId === 'CARD_04')) {
          seedWithCard04 = candidate;
          break;
        }
      }

      const container = document.createElement('div');
      document.body.appendChild(container);
      const ctx = createHostContext({
        assetResolver,
        stringResolver,
      });

      const { unmount } = render(
        <React.StrictMode>
          <ReferenceDuelApp
            mode="solo"
            initialSeed={seedWithCard04}
            assetResolver={ctx.assetResolver}
            stringResolver={ctx.stringResolver}
            onOpenAssetManager={ctx.onOpenAssetManager}
          />
        </React.StrictMode>,
      );

      expect(getContextSpy).toHaveBeenCalledWith('2d');
      expect(fakeCtx2d.setTransform).toHaveBeenCalledWith(2, 0, 0, 2, 0, 0);
      // Review Focus #5 on Canvas too: full-card title must NOT be drawn onto Canvas card faces
      expect(fillTextCalls.some((text) => text.includes('绝对禁区哨兵'))).toBe(false);

      await user.click(screen.getByTestId('game-roll-btn'));
      expect(screen.getByTestId('game-phase')).toHaveAttribute('data-phase', 'MAIN');

      const card04Node = screen
        .getAllByTestId(/^game-hand-card-/)
        .find((el) => el.getAttribute('data-slot-id') === 'CARD_04');
      if (card04Node) {
        await user.click(card04Node);
        expect(screen.getByTestId('game-zone-reserve')).toHaveAttribute('data-drop-legal', 'false');
        await user.click(screen.getByTestId('game-zone-reserve'));
        expect(screen.getByTestId('game-error-banner')).toHaveTextContent(/前线区/);
      }

      unmount();
      expect(cancelRafSpy).toHaveBeenCalled();
      container.remove();
    } finally {
      if (originalDpr) Object.defineProperty(window, 'devicePixelRatio', originalDpr);
      else Reflect.deleteProperty(window, 'devicePixelRatio');
    }
  });

  it('falls back to localStorage tgp:seat:reference-duel:<roomCode> for online reconnect', async () => {
    const originalWs = globalThis.WebSocket;
    Object.defineProperty(globalThis, 'WebSocket', {
      value: MockWebSocket,
      configurable: true,
    });

    try {
      localStorage.setItem(
        'tgp:seat:reference-duel:LS7788',
        JSON.stringify({
          roomCode: 'LS7788',
          playerId: 'p2',
          seatToken: 'local-fallback-token',
          nickname: '乙号选手',
        }),
      );

      const container = document.createElement('div');
      document.body.appendChild(container);
      const ctx = createHostContext({
        mode: 'online',
        roomCode: 'LS7788',
      });

      let handle!: ReturnType<typeof mountReferenceDuelApp>;
      await act(async () => {
        handle = mountReferenceDuelApp(container, ctx);
      });

      const ws = MockWebSocket.instances[0]!;
      act(() => {
        ws.simulateOpen();
      });

      expect(JSON.parse(ws.sent[0] ?? '{}')).toEqual({
        type: 'RECONNECT',
        roomCode: 'LS7788',
        playerId: 'p2',
        seatToken: 'local-fallback-token',
      });

      await act(async () => {
        handle.unmount();
      });
      container.remove();
    } finally {
      Object.defineProperty(globalThis, 'WebSocket', { value: originalWs, configurable: true });
    }
  });

  it('prevents deployed board cards from blocking 2nd zone deployment, keeps hover inspector pointer-events-none outside board, and elevates hand zIndex', async () => {
    const user = userEvent.setup();
    const originalWs = globalThis.WebSocket;
    Object.defineProperty(globalThis, 'WebSocket', {
      value: MockWebSocket,
      configurable: true,
    });

    try {
      sessionStorage.setItem(
        'tgp:seat:reference-duel:ZN2001',
        JSON.stringify({
          roomCode: 'ZN2001',
          playerId: 'p1',
          seatToken: 'tok-zone',
          nickname: '甲号',
        }),
      );

      const container = document.createElement('div');
      document.body.appendChild(container);
      const ctx = createHostContext({
        mode: 'online',
        roomCode: 'ZN2001',
      });

      let handle!: ReturnType<typeof mountReferenceDuelApp>;
      try {
        await act(async () => {
          handle = mountReferenceDuelApp(container, ctx);
        });

        const ws = MockWebSocket.instances[0]!;
        act(() => {
          ws.simulateOpen();
        });

        const baseState = referenceDuelDefinition.createInitialState(
          { playerIds: ['p1', 'p2'] },
          'zone-stack-seed',
        );
        const p1View = referenceDuelDefinition.projectPlayerView(baseState, 'p1');
        p1View.phase = 'MAIN';
        p1View.players.p1!.res = 5;
        p1View.players.p1!.frontline = [{ instanceId: 'p1-CARD_04-1', cardId: 'CARD_04' }];
        p1View.viewerHand = [
          { instanceId: 'p1-CARD_04-2', cardId: 'CARD_04' },
          { instanceId: 'p1-CARD_01-1', cardId: 'CARD_01' },
        ];
        const legalActions: ReferenceDuelAction[] = [
          { type: 'PLAY_CARD', cardInstanceId: 'p1-CARD_04-2', targetZone: 'ZONE_FRONTLINE' },
          { type: 'PLAY_CARD', cardInstanceId: 'p1-CARD_01-1', targetZone: 'ZONE_FRONTLINE' },
          { type: 'END_MAIN' },
        ];

        act(() => {
          ws.simulateServerMessage({
            type: 'GAME_VIEW',
            roomCode: 'ZN2001',
            gameId: 'reference-duel',
            playerId: 'p1',
            view: p1View,
            legalActions,
            outcome: null,
          });
        });

        // Idle deployed board card is inspectable
        const boardCard = screen.getByTestId('game-board-card-p1-CARD_04-1');
        expect(boardCard.className).toContain('pointer-events-auto');

        // Fanned hand z-order: index 0 < index 1 initially; hovering elevates index 0 to zIndex 20
        const slot0 = screen.getByTestId('hand-slot-p1-CARD_04-2');
        const slot1 = screen.getByTestId('hand-slot-p1-CARD_01-1');
        expect(slot0.style.zIndex).toBe('0');
        expect(slot1.style.zIndex).toBe('1');

        const handCard0 = screen.getByTestId('game-hand-card-p1-CARD_04-2');
        await user.hover(handCard0);
        expect(slot0.style.zIndex).toBe('20');

        // Hover CardInspector is pointer-events-none and anchored strictly to layout.inspectorRect
        const hoverInspector = screen.getByTestId('card-inspector');
        expect(hoverInspector.className).toContain('pointer-events-none');
        const expectedLayout = computeStageLayout({
          width: 1280,
          height: 720,
          view: p1View,
          hoveredCardId: null,
          selectedCardId: null,
          draggingCardId: null,
          dragPos: null,
        });
        const inspectorSlot = screen.getByTestId('card-inspector-slot');
        expect(inspectorSlot.style.left).toBe(
          `${(expectedLayout.inspectorRect.x / expectedLayout.width) * 100}%`,
        );
        expect(inspectorSlot.style.top).toBe(
          `${(expectedLayout.inspectorRect.y / expectedLayout.height) * 100}%`,
        );
        expect(inspectorSlot.style.width).toBe(
          `${(expectedLayout.inspectorRect.w / expectedLayout.width) * 100}%`,
        );
        expect(inspectorSlot.style.height).toBe(
          `${(expectedLayout.inspectorRect.h / expectedLayout.height) * 100}%`,
        );

        // Select hand card 0 -> zIndex elevates to 30 and deployed board card yields (pointer-events-none)
        await user.click(handCard0);
        expect(slot0.style.zIndex).toBe('30');
        expect(boardCard.className).toContain('pointer-events-none');

        // Clicking game-zone-frontline deploys 2nd card cleanly onto the same occupied zone
        await user.click(screen.getByTestId('game-zone-frontline'));
        expect(JSON.parse(ws.sent[1] ?? '{}')).toEqual({
          type: 'DISPATCH_ACTION',
          roomCode: 'ZN2001',
          action: {
            type: 'PLAY_CARD',
            cardInstanceId: 'p1-CARD_04-2',
            targetZone: 'ZONE_FRONTLINE',
          },
        });

        // Dragging hand card 1 elevates zIndex to 40 and turns card button pointer-events-none for drop target
        const handCard1 = screen.getByTestId('game-hand-card-p1-CARD_01-1');
        const frontlineZone = screen.getByTestId('game-zone-frontline');
        fireEvent.pointerDown(handCard1, { clientX: 520, clientY: 620, button: 0, pointerId: 1 });
        fireEvent.pointerMove(frontlineZone, { clientX: 340, clientY: 360, pointerId: 1 });
        expect(slot1.style.zIndex).toBe('40');
        expect(handCard1.className).toContain('pointer-events-none');

        fireEvent.pointerUp(frontlineZone, { clientX: 340, clientY: 360, pointerId: 1 });
        expect(JSON.parse(ws.sent[2] ?? '{}')).toEqual({
          type: 'DISPATCH_ACTION',
          roomCode: 'ZN2001',
          action: {
            type: 'PLAY_CARD',
            cardInstanceId: 'p1-CARD_01-1',
            targetZone: 'ZONE_FRONTLINE',
          },
        });

        // Pinned CardInspector switches back to pointer-events-auto so Close button works
        await user.click(screen.getByTestId('card-inspect-btn-p1-CARD_01-1'));
        expect(screen.getByTestId('card-inspector').className).toContain('pointer-events-auto');
        await user.click(screen.getByTestId('close-card-inspector'));
        expect(screen.queryByTestId('card-inspector')).toBeNull();
      } finally {
        await act(async () => {
          handle?.unmount();
        });
        container.remove();
      }
    } finally {
      Object.defineProperty(globalThis, 'WebSocket', { value: originalWs, configurable: true });
    }
  });

  it('guards stale handle unmount generation, clears online room when roomCode resets, and shows Chinese error/disconnect notice', async () => {
    const originalWs = globalThis.WebSocket;
    Object.defineProperty(globalThis, 'WebSocket', {
      value: MockWebSocket,
      configurable: true,
    });

    try {
      const container = document.createElement('div');
      document.body.appendChild(container);
      const ctx1 = createHostContext({
        mode: 'online',
        roomCode: 'ERR001',
      });

      let handle1!: ReturnType<typeof mountReferenceDuelApp>;
      let handle2!: ReturnType<typeof mountReferenceDuelApp>;
      await act(async () => {
        handle1 = mountReferenceDuelApp(container, ctx1);
        // Remount newer generation on same container
        handle2 = mountReferenceDuelApp(container, ctx1);
      });

      // Old handle1.unmount() must NOT tear down handle2
      await act(async () => {
        handle1.unmount();
      });
      expect(screen.getByTestId('reference-duel-app')).toBeInTheDocument();

      const activeWs = MockWebSocket.instances[MockWebSocket.instances.length - 1]!;
      act(() => {
        activeWs.onerror?.(new Event('error'));
      });
      expect(screen.getByTestId('online-waiting-notice')).toHaveTextContent(/异常/);

      // Clearing roomCode back to undefined triggers clean unbound reconnect
      const wsCountBeforeClear = MockWebSocket.instances.length;
      await act(async () => {
        handle2.update({ ...ctx1, roomCode: undefined });
      });
      await waitFor(() => {
        expect(MockWebSocket.instances.length).toBeGreaterThan(wsCountBeforeClear);
      });

      const unboundWs = MockWebSocket.instances[MockWebSocket.instances.length - 1]!;
      act(() => {
        unboundWs.close();
      });
      expect(screen.getByTestId('online-waiting-notice')).toHaveTextContent(/断开/);

      await act(async () => {
        handle2.unmount();
      });
      container.remove();
    } finally {
      Object.defineProperty(globalThis, 'WebSocket', { value: originalWs, configurable: true });
    }
  });

  it('guarantees CardInspector layout.inspectorRect has zero geometric overlap across 1280x720 and 1440x900', () => {
    const rectIntersects = (
      a: { x: number; y: number; w: number; h: number },
      b: { x: number; y: number; w: number; h: number },
    ): boolean =>
      a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

    const initialState = referenceDuelDefinition.createInitialState(
      { playerIds: ['p1', 'p2'] },
      'layout-geometry-seed',
    );
    const p1View = referenceDuelDefinition.projectPlayerView(initialState, 'p1');

    for (const [width, height] of [
      [1280, 720],
      [1440, 900],
    ] as const) {
      const layout = computeStageLayout({
        width,
        height,
        view: p1View,
        hoveredCardId: null,
        selectedCardId: null,
        draggingCardId: null,
        dragPos: null,
      });
      const ins = layout.inspectorRect;
      expect(ins.w).toBeGreaterThanOrEqual(195);
      expect(ins.h).toBeGreaterThanOrEqual(165);
      expect(ins.x).toBeGreaterThanOrEqual(0);
      expect(ins.x + ins.w).toBeLessThanOrEqual(width);
      expect(ins.y).toBeGreaterThanOrEqual(48);
      expect(ins.y + ins.h).toBeLessThanOrEqual(height);

      const stageRegions = [
        layout.boardRect,
        layout.diceTrayRect,
        layout.dieBoxRect,
        layout.commandDockRect,
        layout.handAreaRect,
        layout.viewerStatsRect,
        layout.viewerDeckRect,
        layout.viewerDiscardRect,
        layout.opponentDeckRect,
        layout.opponentDiscardRect,
        layout.opponentBannerRect,
      ];
      for (const region of stageRegions) {
        expect(rectIntersects(ins, region)).toBe(false);
      }
    }
  });

  it('fast-forwards pre-endgame-lethal via playtestScenarioId, preserves state on pack hot-swap, reaches outcome in 1 card, and exports redacted solo DiagnosticsBundle', async () => {
    const user = userEvent.setup();
    const mocks = await generateMockPacks(REFERENCE_DUEL_SLOTS);
    const artworkPack = await decodeAndVerifyTgpPack(mocks.artworkOnly, 'reference-duel', 1);

    const placeholderResolver = trackResolver(createAssetResolver(REFERENCE_DUEL_SLOTS, null));
    const artworkResolver = trackResolver(createAssetResolver(REFERENCE_DUEL_SLOTS, artworkPack));
    const placeholderStrings = createStringResolver(REFERENCE_DUEL_SLOTS.defaultStrings);
    const artworkStrings = createStringResolver(
      REFERENCE_DUEL_SLOTS.defaultStrings,
      artworkPack.strings,
    );

    const recordedLogs: HostDiagnosticLogEntry[] = [
      {
        ts: '2026-12-17T03:00:00.000Z',
        level: 'info',
        source: 'client',
        event: 'portal.mount',
        message: 'Mounted scenario session',
        clientSessionId: 'cs_test_solo_001',
        meta: {
          seatToken: 'should-be-redacted',
          opponentHand: ['secret-card'],
          preview: 'data:image/png;base64,AAAA',
        },
      },
    ];
    const diagnostics: ClientDiagnosticsHandle = {
      clientSessionId: 'cs_test_solo_001',
      record: vi.fn((entry) => {
        recordedLogs.push({
          ts: '2026-12-17T03:00:05.000Z',
          clientSessionId: 'cs_test_solo_001',
          ...entry,
        });
      }),
      getRecentLogs: () => recordedLogs,
      flush: vi.fn(async () => undefined),
    };

    const container = document.createElement('div');
    document.body.appendChild(container);
    const ctx = createHostContext({
      assetResolver: placeholderResolver,
      stringResolver: placeholderStrings,
      playtestScenarioId: 'pre-endgame-lethal',
      diagnostics,
    });

    let handle!: ReturnType<typeof mountReferenceDuelApp>;
    await act(async () => {
      handle = mountReferenceDuelApp(container, ctx);
    });

    try {
      const badge = screen.getByTestId('game-scenario-badge');
      expect(badge).toBeVisible();
      expect(badge.textContent).toMatch(/[\u4e00-\u9fff]/);
      expect(screen.getByTestId('game-phase')).toHaveAttribute('data-phase', 'MAIN');

      const handIdsBefore = screen
        .getAllByTestId(/^game-hand-card-/)
        .map((el) => el.getAttribute('data-instance-id'));

      // Hot-swapping packs via handle.update() must preserve the fast-forwarded state
      await act(async () => {
        handle.update({
          ...ctx,
          assetResolver: artworkResolver,
          stringResolver: artworkStrings,
          activePackMeta: artworkResolver.getActivePackMeta(),
        });
      });

      expect(screen.getByTestId('game-scenario-badge')).toBeVisible();
      expect(screen.getByTestId('game-phase')).toHaveAttribute('data-phase', 'MAIN');
      expect(
        screen.getAllByTestId(/^game-hand-card-/).map((el) => el.getAttribute('data-instance-id')),
      ).toEqual(handIdsBefore);

      // Playing the single CARD_01 wins immediately
      const card01Node = screen
        .getAllByTestId(/^game-hand-card-/)
        .find((el) => el.getAttribute('data-slot-id') === 'CARD_01');
      expect(card01Node).toBeDefined();
      await user.click(card01Node!);
      await user.click(screen.getByTestId('game-zone-frontline'));

      expect(screen.getByTestId('game-outcome')).toBeVisible();
      expect(screen.getByTestId('game-outcome')).toHaveTextContent('p1');

      // Existing replay export stays 100% compatible & dialog must not be clipped by backdrop-blur + overflow-hidden
      await user.click(screen.getByTestId('export-replay-btn'));
      const replayDialog = screen.getByTestId('qa-bridge-bar');
      expect(replayDialog.className).toContain('whitespace-normal');
      for (let p = replayDialog.parentElement; p; p = p.parentElement) {
        const cls = p.getAttribute('class') ?? '';
        expect(cls.includes('backdrop-blur') && cls.includes('overflow-hidden')).toBe(false);
      }
      const replayText = screen.getByTestId('replay-json-output').textContent ?? '';
      const replaySnapshot = JSON.parse(replayText) as ReplaySnapshot<ReferenceDuelAction>;
      expect(verifyReplay(referenceDuelDefinition, replaySnapshot).ok).toBe(true);

      // Export diagnostics bundle -> redacted + verified ReplaySnapshot + clientLogs + no backdrop-blur clip
      await user.click(screen.getByTestId('export-diagnostics-btn'));
      const diagDialog = screen.getByTestId('qa-bridge-bar');
      expect(diagDialog.className).toContain('whitespace-normal');
      for (let p = diagDialog.parentElement; p; p = p.parentElement) {
        const cls = p.getAttribute('class') ?? '';
        expect(cls.includes('backdrop-blur') && cls.includes('overflow-hidden')).toBe(false);
      }
      const diagText = screen.getByTestId('diagnostics-json-output').textContent ?? '';
      expect(diagText).not.toContain('data:image');
      expect(diagText).not.toContain('should-be-redacted');
      expect(diagText).not.toContain('secret-card');

      const bundle = JSON.parse(diagText) as DiagnosticsBundle<ReferenceDuelAction>;
      expect(bundle.schemaVersion).toBe(1);
      expect(bundle.clientSessionId).toBe('cs_test_solo_001');
      expect(bundle.gameId).toBe('reference-duel');
      expect(bundle.mode).toBe('solo');
      expect(bundle.roomCode).toBeNull();
      expect(bundle.scenarioId).toBe('pre-endgame-lethal');
      expect(bundle.activePackMeta).toEqual(artworkResolver.getActivePackMeta());
      expect(bundle.replay).not.toBeNull();
      expect(verifyReplay(referenceDuelDefinition, bundle.replay!).ok).toBe(true);
      expect(bundle.clientLogs).toHaveLength(1);
      expect(bundle.clientLogs[0]?.meta).toEqual({
        seatToken: '[REDACTED]',
        opponentHand: '[REDACTED_HIDDEN_INFO]',
        preview: '[REDACTED_DATA_URI]',
      });

      // Rules drawer must also have whitespace-normal and no backdrop-blur + overflow-hidden ancestor
      await user.click(screen.getByTestId('toggle-rules-drawer'));
      const rulesDrawer = screen.getByTestId('rules-drawer');
      expect(rulesDrawer.className).toContain('whitespace-normal');
      for (let p = rulesDrawer.parentElement; p; p = p.parentElement) {
        const cls = p.getAttribute('class') ?? '';
        expect(cls.includes('backdrop-blur') && cls.includes('overflow-hidden')).toBe(false);
      }
      await user.click(screen.getByTestId('toggle-rules-drawer'));

      // Clicking game-reset-solo-btn resets back to pre-endgame-lethal fast-forwarded state
      await user.click(screen.getByTestId('game-reset-solo-btn'));
      expect(screen.queryByTestId('game-outcome')).toBeNull();
      expect(screen.queryByTestId('diagnostics-json-output')).toBeNull();
      expect(screen.getByTestId('game-scenario-badge')).toBeVisible();
      expect(screen.getByTestId('game-phase')).toHaveAttribute('data-phase', 'MAIN');
      const resetCard05 = screen
        .getAllByTestId(/^game-hand-card-/)
        .find((el) => el.getAttribute('data-slot-id') === 'CARD_05');
      expect(resetCard05).toBeDefined();

      // Trigger pinned CardInspector and invalid zone drop toast, then switch playtestScenarioId -> undefined
      const firstIdAfterReset = resetCard05!.getAttribute('data-instance-id')!;
      await user.click(screen.getByTestId(`card-inspect-btn-${firstIdAfterReset}`));
      expect(screen.getByTestId('card-inspector')).toBeVisible();
      await user.click(resetCard05!);
      await user.click(screen.getByTestId('game-zone-frontline'));
      expect(screen.getByTestId('game-error-banner')).toBeVisible();

      // natural-full-game must not show the fast-forward scenario badge
      await act(async () => {
        handle.update({
          ...ctx,
          playtestScenarioId: 'natural-full-game',
        });
      });
      expect(screen.queryByTestId('game-scenario-badge')).toBeNull();
      expect(screen.queryByTestId('card-inspector')).toBeNull();
      expect(screen.queryByTestId('game-error-banner')).toBeNull();
      expect(screen.getByTestId('game-phase')).toHaveAttribute('data-phase', 'ROLL');

      // Re-open inspector on natural-full-game, then switch playtestScenarioId back to undefined
      const natCardId = screen
        .getAllByTestId(/^game-hand-card-/)[0]!
        .getAttribute('data-instance-id')!;
      await user.click(screen.getByTestId(`card-inspect-btn-${natCardId}`));
      expect(screen.getByTestId('card-inspector')).toBeVisible();

      await act(async () => {
        handle.update({
          ...ctx,
          playtestScenarioId: undefined,
        });
      });
      expect(screen.queryByTestId('game-scenario-badge')).toBeNull();
      expect(screen.queryByTestId('card-inspector')).toBeNull();
      expect(screen.queryByTestId('game-error-banner')).toBeNull();
      expect(screen.getByTestId('game-phase')).toHaveAttribute('data-phase', 'ROLL');
    } finally {
      await act(async () => {
        handle.unmount();
      });
      container.remove();
    }
  });

  it('exports DiagnosticsBundle in online mode (replay: null, roomCode, WS rejection logs) even before GAME_VIEW', async () => {
    const user = userEvent.setup();
    const originalWs = globalThis.WebSocket;
    Object.defineProperty(globalThis, 'WebSocket', {
      value: MockWebSocket,
      configurable: true,
    });

    try {
      const recordedLogs: HostDiagnosticLogEntry[] = [];
      const diagnostics: ClientDiagnosticsHandle = {
        clientSessionId: 'cs_test_online_002',
        record: vi.fn((entry) => {
          recordedLogs.push({
            ts: '2026-12-17T03:05:00.000Z',
            clientSessionId: 'cs_test_online_002',
            ...entry,
          });
        }),
        getRecentLogs: () => recordedLogs,
        flush: vi.fn(async () => undefined),
      };

      const container = document.createElement('div');
      document.body.appendChild(container);
      const ctx = createHostContext({
        mode: 'online',
        roomCode: 'DG9901',
        playtestScenarioId: 'pre-endgame-lethal',
        diagnostics,
      });

      let handle!: ReturnType<typeof mountReferenceDuelApp>;
      await act(async () => {
        handle = mountReferenceDuelApp(container, ctx);
      });

      try {
        // playtestScenarioId must be ignored in online mode and export-diagnostics-btn must remain enabled
        expect(screen.queryByTestId('game-scenario-badge')).toBeNull();
        expect(screen.getByTestId('export-diagnostics-btn')).toBeEnabled();

        const ws = MockWebSocket.instances[0]!;
        act(() => {
          ws.simulateOpen();
          ws.simulateServerMessage({
            type: 'ACTION_REJECTED',
            roomCode: 'DG9901',
            clauseId: 'R-TURN-01',
            reason: '当前并非你的回合',
          });
        });

        await user.click(screen.getByTestId('export-diagnostics-btn'));
        const diagText = screen.getByTestId('diagnostics-json-output').textContent ?? '';
        expect(diagText).not.toContain('data:image');

        const bundle = JSON.parse(diagText) as DiagnosticsBundle<ReferenceDuelAction>;
        expect(bundle.schemaVersion).toBe(1);
        expect(bundle.clientSessionId).toBe('cs_test_online_002');
        expect(bundle.mode).toBe('online');
        expect(bundle.roomCode).toBe('DG9901');
        expect(bundle.scenarioId).toBeNull();
        expect(bundle.replay).toBeNull();
        expect(bundle.clientLogs.some((log) => log.event === 'online.action_rejected')).toBe(true);
      } finally {
        await act(async () => {
          handle.unmount();
        });
        container.remove();
      }
    } finally {
      Object.defineProperty(globalThis, 'WebSocket', { value: originalWs, configurable: true });
    }
  });

  it('portals RulesDrawer & QaBridgeBar to document.body at z-40 (above z-30 outcome, below z-50 asset modal) with zero backdrop-blur ancestors (BUG-01)', async () => {
    const user = userEvent.setup();
    const assetResolver = trackResolver(createAssetResolver(REFERENCE_DUEL_SLOTS, null));
    const stringResolver = createStringResolver(REFERENCE_DUEL_SLOTS.defaultStrings);

    render(
      <ReferenceDuelApp
        mode="solo"
        playtestScenarioId="pre-endgame-lethal"
        assetResolver={assetResolver}
        stringResolver={stringResolver}
        onOpenAssetManager={vi.fn()}
      />,
    );

    const assertNoBackdropAncestor = (el: HTMLElement): void => {
      expect(el.parentElement).toBe(document.body);
      expect(el.className).toContain('z-40');
      expect(el.className).not.toContain('z-[55]');
      expect(el.className).toContain('whitespace-normal');
      for (let p = el.parentElement; p; p = p.parentElement) {
        expect(p.getAttribute('class') ?? '').not.toContain('backdrop-blur');
      }
    };

    await user.click(screen.getByTestId('toggle-rules-drawer'));
    assertNoBackdropAncestor(screen.getByTestId('rules-drawer'));

    await user.click(screen.getByTestId('export-replay-btn'));
    assertNoBackdropAncestor(screen.getByTestId('qa-bridge-bar'));

    await user.click(screen.getByTestId('export-diagnostics-btn'));
    assertNoBackdropAncestor(screen.getByTestId('qa-bridge-bar'));
  });

  it('keeps all 4 left-column piles strictly inside boardRect Y bounds with zero overlap across 992x996, 1280x720, and 1440x900 (BUG-02)', () => {
    const rectIntersects = (
      a: { x: number; y: number; w: number; h: number },
      b: { x: number; y: number; w: number; h: number },
    ): boolean =>
      a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

    const initialState = referenceDuelDefinition.createInitialState(
      { playerIds: ['p1', 'p2'] },
      'pile-geometry-seed',
    );
    const p1View = referenceDuelDefinition.projectPlayerView(initialState, 'p1');

    for (const [width, height] of [
      [992, 996],
      [1280, 720],
      [1440, 900],
    ] as const) {
      const layout = computeStageLayout({
        width,
        height,
        view: p1View,
        hoveredCardId: null,
        selectedCardId: null,
        draggingCardId: null,
        dragPos: null,
      });

      const piles = [
        layout.opponentDeckRect,
        layout.opponentDiscardRect,
        layout.viewerDeckRect,
        layout.viewerDiscardRect,
      ];

      for (const pile of piles) {
        expect(pile.x).toBeGreaterThanOrEqual(0);
        expect(pile.y).toBeGreaterThanOrEqual(layout.boardRect.y);
        expect(pile.y + pile.h).toBeLessThanOrEqual(layout.boardRect.y + layout.boardRect.h);
        expect(rectIntersects(pile, layout.boardRect)).toBe(false);
        expect(rectIntersects(pile, layout.viewerStatsRect)).toBe(false);
        expect(rectIntersects(pile, layout.opponentBannerRect)).toBe(false);
      }

      for (let i = 0; i < piles.length; i += 1) {
        for (let j = i + 1; j < piles.length; j += 1) {
          expect(rectIntersects(piles[i]!, piles[j]!)).toBe(false);
        }
      }

      expect(
        layout.opponentDiscardRect.y - (layout.opponentDeckRect.y + layout.opponentDeckRect.h),
      ).toBeGreaterThanOrEqual(8);
      expect(
        layout.viewerDiscardRect.y - (layout.viewerDeckRect.y + layout.viewerDeckRect.h),
      ).toBeGreaterThanOrEqual(8);
      expect(
        layout.viewerDeckRect.y - (layout.opponentDiscardRect.y + layout.opponentDiscardRect.h),
      ).toBeGreaterThanOrEqual(18);
    }
  });

  it('wraps Canvas card Chinese text within safe bounds without vertical overlap and keeps full-card zero-text (BUG-04)', async () => {
    const measureStringWidth = (text: string): number =>
      Array.from(text).reduce((sum, ch) => sum + (/[\u4e00-\u9fff：，。]/.test(ch) ? 12 : 6.5), 0);

    const drawnTexts: Array<{ text: string; x: number; y: number; maxWidth?: number }> = [];
    const fakeCtx = {
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      closePath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      quadraticCurveTo: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      clip: vi.fn(),
      translate: vi.fn(),
      rotate: vi.fn(),
      setLineDash: vi.fn(),
      drawImage: vi.fn(),
      measureText: vi.fn((text: string) => ({ width: measureStringWidth(text) })),
      fillText: vi.fn((text: string, x: number, y: number, maxWidth?: number) => {
        drawnTexts.push({ text, x, y, maxWidth });
      }),
      fillStyle: '#000',
      strokeStyle: '#000',
      lineWidth: 1,
      font: '12px system-ui, sans-serif',
      textAlign: 'left',
      textBaseline: 'top',
      shadowColor: 'transparent',
      shadowBlur: 0,
      shadowOffsetY: 0,
    } as unknown as CanvasRenderingContext2D;

    const wrappedCard01 = wrapCanvasText(fakeCtx, '对对手造成 3 点攻击', 131, 3);
    expect(wrappedCard01).toEqual(['对对手造成 3 点攻击']);

    const wrappedCard05 = wrapCanvasText(fakeCtx, '后备区：回合结束获得 +1 资源', 131, 3);
    expect(wrappedCard05.length).toBe(2);
    for (const line of wrappedCard05) {
      expect(measureStringWidth(line)).toBeLessThanOrEqual(131);
      expect(line).not.toContain('…');
    }

    const truncatedLong = wrapCanvasText(
      fakeCtx,
      '第一段说明文本超长内容继续延伸直到第二行和第三行依然写不完需要省略号结尾',
      90,
      2,
    );
    expect(truncatedLong).toHaveLength(2);
    expect(truncatedLong[1]).toMatch(/…$/);
    expect(measureStringWidth(truncatedLong[1]!)).toBeLessThanOrEqual(90);

    const placeholderResolver = trackResolver(createAssetResolver(REFERENCE_DUEL_SLOTS, null));
    const stringResolver = createStringResolver(REFERENCE_DUEL_SLOTS.defaultStrings);
    drawCardOnCanvas(fakeCtx, {
      card: { instanceId: 'p1-CARD_05-1', cardId: 'CARD_05' },
      rect: { x: 200, y: 460, w: 151.5, h: 212.2 },
      angleRad: 0,
      playable: true,
      highlighted: false,
      compact: false,
      assetResolver: placeholderResolver,
      stringResolver,
      getTexture: () => null,
    });

    expect(fakeCtx.clip).toHaveBeenCalled();
    const descLines = drawnTexts.filter(
      (entry) => entry.text.includes('后备区') || entry.text.includes('资源'),
    );
    expect(descLines).toHaveLength(2);
    expect(descLines[1]!.y - descLines[0]!.y).toBeGreaterThanOrEqual(Math.ceil(12 * 1.42));

    // Full-card mode remains 100% zero overlaid text
    drawnTexts.length = 0;
    const mocks = await generateMockPacks(REFERENCE_DUEL_SLOTS);
    const fullPack = await decodeAndVerifyTgpPack(mocks.fullCard, 'reference-duel', 1);
    const fullResolver = trackResolver(createAssetResolver(REFERENCE_DUEL_SLOTS, fullPack));
    drawCardOnCanvas(fakeCtx, {
      card: { instanceId: 'p1-CARD_05-1', cardId: 'CARD_05' },
      rect: { x: 200, y: 460, w: 151.5, h: 212.2 },
      angleRad: 0,
      playable: true,
      highlighted: false,
      compact: false,
      assetResolver: fullResolver,
      stringResolver,
      getTexture: () => null,
    });
    expect(drawnTexts).toHaveLength(0);
  });

  it('keeps top HUD title, phase, and 6-char roomCode non-truncated and separates scenario badge, chip metadata, floating texts, outcome banner, and inspect button (BUG-05/07/08/09)', async () => {
    const user = userEvent.setup();
    const assetResolver = trackResolver(createAssetResolver(REFERENCE_DUEL_SLOTS, null));
    const stringResolver = createStringResolver(REFERENCE_DUEL_SLOTS.defaultStrings);

    // Part 1: Online mode keeps full 6-char roomCode & title non-truncated
    const originalWs = globalThis.WebSocket;
    Object.defineProperty(globalThis, 'WebSocket', {
      value: MockWebSocket,
      configurable: true,
    });
    try {
      sessionStorage.setItem(
        'tgp:seat:reference-duel:6ZC6GS',
        JSON.stringify({
          roomCode: '6ZC6GS',
          playerId: 'p1',
          seatToken: 'tok-6zc6gs',
          nickname: '甲号',
        }),
      );
      const { unmount: unmountOnline } = render(
        <ReferenceDuelApp
          mode="online"
          roomCode="6ZC6GS"
          assetResolver={assetResolver}
          stringResolver={stringResolver}
          onOpenAssetManager={vi.fn()}
        />,
      );
      const topLeftBar = screen.getByTestId('hud-top-left-bar');
      expect(topLeftBar.className).not.toContain('overflow-hidden');
      expect(topLeftBar.className).not.toContain('max-w-[calc(54vw');
      expect(screen.getByTestId('game-title')).toHaveTextContent('参考对决');
      expect(screen.getByTestId('game-title').className).toContain('shrink-0');
      expect(screen.getByTestId('game-room-code')).toHaveTextContent('6ZC6GS');
      expect(screen.getByTestId('game-room-code').className).toContain('shrink-0');
      unmountOnline();
    } finally {
      Object.defineProperty(globalThis, 'WebSocket', { value: originalWs, configurable: true });
    }

    // Part 2: Solo scenario badge sits outside top-left bar, CardInspector uses nowrap chips, inspect button sits bottom-left, outcome sits centered with actions
    const onExitToShelf = vi.fn();
    render(
      <ReferenceDuelApp
        mode="solo"
        playtestScenarioId="pre-endgame-lethal"
        assetResolver={assetResolver}
        stringResolver={stringResolver}
        onExitToShelf={onExitToShelf}
        onOpenAssetManager={vi.fn()}
      />,
    );

    const scenarioBadge = screen.getByTestId('game-scenario-badge');
    expect(screen.getByTestId('hud-top-left-bar').contains(scenarioBadge)).toBe(false);
    expect(scenarioBadge.className).toContain('top-[50px]');
    expect(scenarioBadge.className).toContain('whitespace-normal');

    const firstCard = screen.getAllByTestId(/^game-hand-card-/)[0]!;
    const firstInstanceId = firstCard.getAttribute('data-instance-id')!;
    const inspectBtn = screen.getByTestId(`card-inspect-btn-${firstInstanceId}`);
    expect(inspectBtn.className).toContain('bottom-1.5');
    expect(inspectBtn.className).toContain('left-1.5');
    expect(inspectBtn.className).not.toContain('top-1');

    // Dragging switches inspectBtn to pointer-events-none
    const frontlineZone = screen.getByTestId('game-zone-frontline');
    fireEvent.pointerDown(firstCard, { clientX: 500, clientY: 620, button: 0, pointerId: 1 });
    fireEvent.pointerMove(frontlineZone, { clientX: 340, clientY: 360, pointerId: 1 });
    expect(inspectBtn.className).toContain('pointer-events-none');
    fireEvent.pointerCancel(window);

    // CardInspector metadata uses compact whitespace-nowrap chips (BUG-07)
    await user.click(inspectBtn);
    const metaBox = screen.getByTestId('card-inspector-meta');
    const chips = Array.from(metaBox.children);
    expect(chips).toHaveLength(3);
    for (const chip of chips) {
      expect(chip.className).toContain('whitespace-nowrap');
    }

    // Trigger win -> outcome centered at top-[38%] with reset & exit buttons (BUG-08)
    const card01Node = screen
      .getAllByTestId(/^game-hand-card-/)
      .find((el) => el.getAttribute('data-slot-id') === 'CARD_01');
    await user.click(card01Node!);
    await user.click(screen.getByTestId('game-zone-frontline'));

    const outcomeBanner = screen.getByTestId('game-outcome');
    expect(outcomeBanner.className).toContain('top-[38%]');
    expect(outcomeBanner.className).toContain('-translate-y-1/2');
    expect(outcomeBanner.className).toContain('z-30');
    expect(screen.getByTestId('game-outcome-reset-btn')).toHaveTextContent('重开对局');
    await user.click(screen.getByTestId('game-outcome-exit-btn'));
    expect(onExitToShelf).toHaveBeenCalledTimes(1);

    // Part 3: StageEffectsManager staggers concurrent floating texts vertically (BUG-08)
    const effects = new StageEffectsManager();
    const baseState = referenceDuelDefinition.createInitialState(
      { playerIds: ['p1', 'p2'] },
      'fx-stagger-seed',
    );
    const prevView = referenceDuelDefinition.projectPlayerView(baseState, 'p1');
    const nextView = structuredClone(prevView);
    nextView.players.p1!.hp -= 2;
    nextView.players.p1!.shd += 1;
    nextView.players.p1!.res += 2;
    const layout = computeStageLayout({
      width: 1280,
      height: 720,
      view: nextView,
      hoveredCardId: null,
      selectedCardId: null,
      draggingCardId: null,
      dragPos: null,
    });
    effects.recordViewTransition(prevView, nextView, layout, stringResolver);
    expect(effects.floatingTexts).toHaveLength(3);
    const sortedY = [...effects.floatingTexts].map((ft) => ft.y).sort((a, b) => a - b);
    expect(sortedY[1]! - sortedY[0]!).toBeGreaterThanOrEqual(22);
    expect(sortedY[2]! - sortedY[1]!).toBeGreaterThanOrEqual(22);
  });
});
