import React from 'react';
import '@testing-library/jest-dom/vitest';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  createAssetResolver,
  createStringResolver,
  decodeAndVerifyTgpPack,
  generateMockPacks,
  type AssetResolver,
} from '@factory/asset-kit';
import { verifyReplay, type ReplaySnapshot } from '@factory/core';
import { REFERENCE_DUEL_SLOTS } from '@game/reference-duel-assets';
import {
  referenceDuelDefinition,
  type PublicCardItem,
  type ReferenceDuelAction,
} from '@game/reference-duel-rules';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CardView, ReferenceDuelApp, RulesDrawer } from '../src/index.js';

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

afterEach(() => {
  cleanup();
  while (activeResolvers.length > 0) {
    activeResolvers.pop()?.dispose();
  }
  MockWebSocket.instances = [];
  sessionStorage.clear();
  vi.restoreAllMocks();
});

const CARD_01_ITEM: PublicCardItem = {
  instanceId: 'p1-CARD_01-1',
  cardId: 'CARD_01',
};

describe('@game/reference-duel-app CardView & GameClient', () => {
  it('renders procedural SVG placeholder and neutral strings in placeholder mode and plays solo to MAIN and bot turn', async () => {
    const user = userEvent.setup();
    const assetResolver = trackResolver(createAssetResolver(REFERENCE_DUEL_SLOTS, null));
    const stringResolver = createStringResolver(REFERENCE_DUEL_SLOTS.defaultStrings);

    const { unmount } = render(
      <CardView
        card={CARD_01_ITEM}
        assetResolver={assetResolver}
        stringResolver={stringResolver}
        testId="standalone-card"
      />,
    );

    const cardNode = screen.getByTestId('standalone-card');
    expect(cardNode.querySelector('[data-render-mode="placeholder"]')).not.toBeNull();
    expect(cardNode.querySelector('svg')).not.toBeNull();
    expect(screen.getByTestId('card-overlay-title')).toHaveTextContent('Card 01: Direct Strike');
    expect(cardNode).toHaveTextContent('Deal 3 Attack to opponent');
    unmount();

    render(
      <ReferenceDuelApp
        mode="solo"
        assetResolver={assetResolver}
        stringResolver={stringResolver}
        onOpenAssetManager={vi.fn()}
      />,
    );

    expect(screen.getByTestId('game-active-pack-badge')).toHaveTextContent(/Placeholder/i);
    expect(screen.getByTestId('game-phase')).toHaveTextContent('ROLL');
    expect(screen.getByTestId('game-active-player')).toHaveTextContent('p1');
    expect(screen.getByTestId('game-viewer-id')).toHaveTextContent('p1');
    expect(screen.getByTestId('game-roll-btn')).toBeEnabled();
    expect(screen.getByTestId('game-end-main-btn')).toBeDisabled();

    await user.click(screen.getByTestId('game-roll-btn'));
    expect(screen.getByTestId('game-phase')).toHaveTextContent('MAIN');
    expect(screen.getByTestId('game-end-main-btn')).toBeEnabled();

    await user.click(screen.getByTestId('game-end-main-btn'));

    // Bot (p2) automatically executes its turn and hands back to p1 in Round 2 ROLL
    await waitFor(() => {
      expect(screen.getByTestId('game-active-player')).toHaveTextContent('p1');
      expect(screen.getByTestId('game-phase')).toHaveTextContent(/Round\s*2.*ROLL|ROLL/i);
    });
  });

  it('renders artwork-only pack mode with artwork <img>, cost badge, inline icons, and overridden title', async () => {
    const mocks = await generateMockPacks(REFERENCE_DUEL_SLOTS);
    const decoded = await decodeAndVerifyTgpPack(mocks.artworkOnly, 'reference-duel', 1);
    const assetResolver = trackResolver(createAssetResolver(REFERENCE_DUEL_SLOTS, decoded));
    const stringResolver = createStringResolver(
      REFERENCE_DUEL_SLOTS.defaultStrings,
      decoded.strings,
    );

    render(
      <CardView
        card={CARD_01_ITEM}
        assetResolver={assetResolver}
        stringResolver={stringResolver}
        testId="artwork-card"
      />,
    );

    const cardNode = screen.getByTestId('artwork-card');
    const artworkImg = screen.getByTestId('card-artwork-img') as HTMLImageElement;
    expect(artworkImg).toHaveAttribute('src', assetResolver.resolve('CARD_01').mode === 'pack'
      ? (assetResolver.resolve('CARD_01') as { objectUrl: string }).objectUrl
      : '');
    expect(screen.getByTestId('card-overlay-title')).toHaveTextContent('[MOCK] Card 01: Direct Strike');
    expect(cardNode).toHaveTextContent('2');
    expect(cardNode).toHaveTextContent('Deal 3 [MOCK] Attack to opponent');

    // Inline icon (ICON_ATK or TOKEN_RES) resolved via AssetResolver inside card frame
    const inlineIcon = cardNode.querySelector('[data-slot-id="ICON_ATK"]');
    expect(inlineIcon).not.toBeNull();
    expect(inlineIcon?.tagName.toLowerCase()).toBe('img');
  });

  it('renders full-card mode without card-overlay-title or face text, while keeping structured aria-label and card-inspector (Review Focus #5)', async () => {
    const user = userEvent.setup();
    const mocks = await generateMockPacks(REFERENCE_DUEL_SLOTS);
    const decoded = await decodeAndVerifyTgpPack(mocks.fullCard, 'reference-duel', 1);
    const customStrings = {
      ...decoded.strings,
      CARD_01: 'Crimson Fang <3>',
      ICON_ATK: 'Strike',
    };
    const assetResolver = trackResolver(createAssetResolver(REFERENCE_DUEL_SLOTS, decoded));
    const stringResolver = createStringResolver(
      REFERENCE_DUEL_SLOTS.defaultStrings,
      customStrings,
    );

    render(
      <CardView
        card={CARD_01_ITEM}
        assetResolver={assetResolver}
        stringResolver={stringResolver}
        testId="full-card-wrapper"
      />,
    );

    const fullImg = screen.getByTestId('card-full-img') as HTMLImageElement;
    const expectedResolved = assetResolver.resolve('CARD_01');
    expect(expectedResolved.mode).toBe('pack');
    if (expectedResolved.mode === 'pack') {
      expect(fullImg).toHaveAttribute('src', expectedResolved.objectUrl);
    }

    // Strict Review Focus #5: zero overlaid title/cost/effect text on card face
    expect(screen.queryByTestId('card-overlay-title')).toBeNull();
    expect(screen.queryByTestId('card-artwork-img')).toBeNull();

    const wrapper = screen.getByTestId('full-card-wrapper');
    const faceNode = wrapper.querySelector('[data-slot-id="CARD_01"]');
    expect(faceNode).not.toBeNull();
    expect(faceNode?.getAttribute('data-render-mode')).toBe('full-card');
    expect(faceNode?.textContent?.trim()).toBe('');

    const ariaLabel = faceNode?.getAttribute('aria-label') ?? '';
    expect(ariaLabel).toContain('Crimson Fang <3>');
    expect(ariaLabel).toContain('2');
    expect(ariaLabel).toContain('Deal 3 Strike to opponent');

    expect(screen.queryByTestId('card-inspector')).toBeNull();

    await user.click(screen.getByTestId('card-inspect-btn-p1-CARD_01-1'));

    const inspector = screen.getByTestId('card-inspector');
    expect(inspector).toHaveTextContent('Crimson Fang <3>');
    expect(inspector).toHaveTextContent('Cost: 2');
    expect(inspector).toHaveTextContent('Deal 3 Strike to opponent');
  });

  it('falls back gracefully to placeholders on partial50 packs without crashing', async () => {
    const mocks = await generateMockPacks(REFERENCE_DUEL_SLOTS);
    const partialPack = await decodeAndVerifyTgpPack(mocks.partial50, 'reference-duel', 1);
    const assetResolver = trackResolver(createAssetResolver(REFERENCE_DUEL_SLOTS, partialPack));
    const stringResolver = createStringResolver(
      REFERENCE_DUEL_SLOTS.defaultStrings,
      partialPack.strings,
    );

    const { container } = render(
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
    // partial50 intentionally omits DIE_1_FACE_6 and ICON_RES while packing others
    expect(container.querySelector('[data-slot-id="DIE_1_FACE_6"][data-render-mode="placeholder"]')).not.toBeNull();
    expect(container.querySelector('[data-slot-id="ICON_RES"][data-render-mode="placeholder"]')).not.toBeNull();
    expect(container.querySelector('img[data-slot-id="BOARD_MAIN"]')).not.toBeNull();
  });

  it('renders external strings safely against XSS without double-escaping and falls back on missing keys', async () => {
    const assetResolver = trackResolver(createAssetResolver(REFERENCE_DUEL_SLOTS, null));
    const stringResolver = createStringResolver(
      {
        TOKEN_RES: 'RES',
        ICON_ATK: '<b>ATK</b>',
      },
      {
        CARD_01: '<script>window.__xss=1</script>Fire & "Ice"',
      },
    );

    const { container } = render(
      <CardView
        card={CARD_01_ITEM}
        assetResolver={assetResolver}
        stringResolver={stringResolver}
        testId="xss-card"
      />,
    );

    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('b')).toBeNull();
    expect(screen.getByTestId('card-overlay-title')).toHaveTextContent(
      '<script>window.__xss=1</script>Fire & "Ice"',
    );
    expect(screen.getByTestId('xss-card')).toHaveTextContent('Deal 3 <b>ATK</b> to opponent');
    expect(container.innerHTML).not.toContain('&amp;lt;');

    const missingKeyResolver = createStringResolver({});
    const user = userEvent.setup();
    render(<RulesDrawer stringResolver={missingKeyResolver} />);
    await user.click(screen.getByTestId('toggle-rules-drawer'));
    const rulesDrawer = screen.getByTestId('rules-drawer');
    expect(rulesDrawer).toHaveTextContent('[GAME_TITLE]');
    expect(rulesDrawer).toHaveTextContent('[CARD_01]');
  });

  it('displays interpolated RulesDrawer and exports verifiable privacy-safe ReplaySnapshot in QaBridgeBar', async () => {
    const user = userEvent.setup();
    const mocks = await generateMockPacks(REFERENCE_DUEL_SLOTS);
    const artworkPack = await decodeAndVerifyTgpPack(mocks.artworkOnly, 'reference-duel', 1);
    const assetResolver = trackResolver(createAssetResolver(REFERENCE_DUEL_SLOTS, artworkPack));
    const stringResolver = createStringResolver(
      REFERENCE_DUEL_SLOTS.defaultStrings,
      artworkPack.strings,
    );

    render(
      <ReferenceDuelApp
        mode="solo"
        assetResolver={assetResolver}
        stringResolver={stringResolver}
        onOpenAssetManager={vi.fn()}
      />,
    );

    await user.click(screen.getByTestId('toggle-rules-drawer'));
    const drawer = screen.getByTestId('rules-drawer');
    expect(drawer).toHaveTextContent('R-SETUP-01');
    expect(drawer).toHaveTextContent('[MOCK] Card 01: Direct Strike');

    await user.click(screen.getByTestId('game-roll-btn'));
    await user.click(screen.getByTestId('export-replay-btn'));

    const outputPre = screen.getByTestId('replay-json-output');
    const rawJson = outputPre.textContent ?? '';
    expect(rawJson).not.toContain('data:');
    expect(rawJson).not.toContain('[MOCK]');

    const snapshot = JSON.parse(rawJson) as ReplaySnapshot<ReferenceDuelAction>;
    expect(snapshot.gameId).toBe('reference-duel');
    expect(snapshot.activePackMeta).toEqual({
      packId: artworkPack.manifest.packId,
      renderMode: 'artwork-only',
    });
    expect(snapshot.actionLog.length).toBeGreaterThanOrEqual(1);
    expect(verifyReplay(referenceDuelDefinition, snapshot).ok).toBe(true);
  });

  it('runs cleanly under React.StrictMode and supports online room creation, sessionStorage seatToken persistence, and RECONNECT', async () => {
    const user = userEvent.setup();
    const originalWs = globalThis.WebSocket;
    Object.defineProperty(globalThis, 'WebSocket', {
      value: MockWebSocket,
      configurable: true,
    });

    try {
      const assetResolver = trackResolver(createAssetResolver(REFERENCE_DUEL_SLOTS, null));
      const stringResolver = createStringResolver(REFERENCE_DUEL_SLOTS.defaultStrings);
      const onOpenAssetManager = vi.fn();
      const onRoomCodeChange = vi.fn();

      // Verify StrictMode solo stability, no duplicate actionLog entries, and valid replay
      const { unmount: unmountSolo } = render(
        <React.StrictMode>
          <ReferenceDuelApp
            mode="solo"
            initialSeed="strict-solo-replay"
            assetResolver={assetResolver}
            stringResolver={stringResolver}
            onOpenAssetManager={onOpenAssetManager}
          />
        </React.StrictMode>,
      );

      await user.click(screen.getByTestId('game-open-asset-manager'));
      expect(onOpenAssetManager).toHaveBeenCalledTimes(1);
      await user.click(screen.getByTestId('game-roll-btn'));
      expect(screen.getByTestId('game-phase')).toHaveTextContent('MAIN');
      await user.click(screen.getByTestId('game-draw-btn'));
      await user.click(screen.getByTestId('game-end-main-btn'));

      await waitFor(() => {
        expect(screen.getByTestId('game-active-player')).toHaveTextContent('p1');
        expect(screen.getByTestId('game-phase')).toHaveTextContent(/Round\s*2\/8.*ROLL/);
      });

      await user.click(screen.getByTestId('export-replay-btn'));
      const strictSnapshot = JSON.parse(
        screen.getByTestId('replay-json-output').textContent ?? '{}',
      ) as ReplaySnapshot<ReferenceDuelAction>;
      expect(verifyReplay(referenceDuelDefinition, strictSnapshot).ok).toBe(true);
      expect(
        strictSnapshot.actionLog.filter(
          (entry) => entry.actorId === 'p1' && entry.action.type === 'ROLL_DIE',
        ),
      ).toHaveLength(1);
      expect(
        strictSnapshot.actionLog.filter(
          (entry) => entry.actorId === 'p1' && entry.action.type === 'DRAW_CARD',
        ),
      ).toHaveLength(1);
      expect(
        strictSnapshot.actionLog.filter(
          (entry) => entry.actorId === 'p1' && entry.action.type === 'END_MAIN',
        ),
      ).toHaveLength(1);
      expect(
        strictSnapshot.actionLog.filter(
          (entry) => entry.actorId === 'p2' && entry.action.type === 'ROLL_DIE',
        ),
      ).toHaveLength(1);
      unmountSolo();

      // Verify online mode flow + sessionStorage seatToken + page reload RECONNECT
      const { unmount: unmountOnline } = render(
        <ReferenceDuelApp
          mode="online"
          nickname="Alice"
          assetResolver={assetResolver}
          stringResolver={stringResolver}
          onOpenAssetManager={onOpenAssetManager}
          onRoomCodeChange={onRoomCodeChange}
        />,
      );

      expect(MockWebSocket.instances.length).toBe(1);
      const ws1 = MockWebSocket.instances[0]!;
      act(() => {
        ws1.simulateOpen();
      });

      await user.click(screen.getByTestId('game-create-room-btn'));
      const createMsg = JSON.parse(ws1.sent[0] ?? '{}') as { type: string; nickname: string };
      expect(createMsg.type).toBe('CREATE_ROOM');
      expect(createMsg.nickname).toBe('Alice');

      act(() => {
        ws1.simulateServerMessage({
          type: 'ROOM_JOINED',
          roomCode: 'AB12CD',
          gameId: 'reference-duel',
          playerId: 'p1',
          seatToken: 'secret-seat-token-1',
          isHost: true,
        });
        ws1.simulateServerMessage({
          type: 'ROOM_STATE',
          roomCode: 'AB12CD',
          gameId: 'reference-duel',
          status: 'WAITING',
          seats: [
            { playerId: 'p1', nickname: 'Alice', isBot: false, connected: true, isHost: true },
            { playerId: 'p2', nickname: 'Bob', isBot: false, connected: true, isHost: false },
          ],
        });
      });

      expect(screen.getByTestId('game-room-code')).toHaveTextContent('AB12CD');
      expect(onRoomCodeChange).toHaveBeenCalledWith('AB12CD');
      expect(JSON.parse(sessionStorage.getItem('tgp:seat:reference-duel:AB12CD') ?? '{}')).toEqual({
        roomCode: 'AB12CD',
        playerId: 'p1',
        seatToken: 'secret-seat-token-1',
        nickname: 'Alice',
      });

      await user.click(screen.getByTestId('game-start-online-btn'));
      expect(JSON.parse(ws1.sent[1] ?? '{}')).toEqual({
        type: 'START_GAME',
        roomCode: 'AB12CD',
      });

      const initialState = referenceDuelDefinition.createInitialState(
        { playerIds: ['p1', 'p2'] },
        'online-seed-1',
      );
      const p1View = referenceDuelDefinition.projectPlayerView(initialState, 'p1');
      const p1Legal = referenceDuelDefinition.getLegalActions(initialState, 'p1');

      act(() => {
        ws1.simulateServerMessage({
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
      expect(screen.getByTestId('game-phase')).toHaveTextContent('ROLL');
      expect(
        screen.getByTestId(`game-hand-card-${p1View.viewerHand[0]!.instanceId}`),
      ).toBeInTheDocument();

      await user.click(screen.getByTestId('game-roll-btn'));
      expect(JSON.parse(ws1.sent[2] ?? '{}')).toEqual({
        type: 'DISPATCH_ACTION',
        roomCode: 'AB12CD',
        action: { type: 'ROLL_DIE' },
      });

      // Simulate page reload with ?mode=online&room=AB12CD
      unmountOnline();
      render(
        <ReferenceDuelApp
          mode="online"
          roomCode="AB12CD"
          assetResolver={assetResolver}
          stringResolver={stringResolver}
          onOpenAssetManager={onOpenAssetManager}
        />,
      );

      const ws2 = MockWebSocket.instances[1]!;
      act(() => {
        ws2.simulateOpen();
      });

      expect(JSON.parse(ws2.sent[0] ?? '{}')).toEqual({
        type: 'RECONNECT',
        roomCode: 'AB12CD',
        seatToken: 'secret-seat-token-1',
      });

      act(() => {
        ws2.simulateServerMessage({
          type: 'ROOM_JOINED',
          roomCode: 'AB12CD',
          gameId: 'reference-duel',
          playerId: 'p1',
          seatToken: 'secret-seat-token-1',
          isHost: true,
        });
        ws2.simulateServerMessage({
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
      expect(within(screen.getByTestId('game-room-code')).getByText('AB12CD')).toBeInTheDocument();
    } finally {
      Object.defineProperty(globalThis, 'WebSocket', { value: originalWs, configurable: true });
    }
  });

  it('clears stale online room and game view state when toggling online -> solo -> online', async () => {
    const originalWs = globalThis.WebSocket;
    Object.defineProperty(globalThis, 'WebSocket', {
      value: MockWebSocket,
      configurable: true,
    });

    try {
      const assetResolver = trackResolver(createAssetResolver(REFERENCE_DUEL_SLOTS, null));
      const stringResolver = createStringResolver(REFERENCE_DUEL_SLOTS.defaultStrings);
      const onOpenAssetManager = vi.fn();

      const { rerender } = render(
        <ReferenceDuelApp
          mode="online"
          nickname="Alice"
          assetResolver={assetResolver}
          stringResolver={stringResolver}
          onOpenAssetManager={onOpenAssetManager}
        />,
      );

      expect(MockWebSocket.instances).toHaveLength(1);
      const ws1 = MockWebSocket.instances[0]!;
      act(() => {
        ws1.simulateOpen();
      });

      const initialState = referenceDuelDefinition.createInitialState(
        { playerIds: ['p1', 'p2'] },
        'toggle-reset-seed',
      );
      const p1View = referenceDuelDefinition.projectPlayerView(initialState, 'p1');
      const p1Legal = referenceDuelDefinition.getLegalActions(initialState, 'p1');

      act(() => {
        ws1.simulateServerMessage({
          type: 'ROOM_JOINED',
          roomCode: 'RM99ZZ',
          gameId: 'reference-duel',
          playerId: 'p1',
          seatToken: 'tok-toggle',
          isHost: true,
        });
        ws1.simulateServerMessage({
          type: 'ROOM_STATE',
          roomCode: 'RM99ZZ',
          gameId: 'reference-duel',
          status: 'PLAYING',
          seats: [
            { playerId: 'p1', nickname: 'Alice', isBot: false, connected: true, isHost: true },
            { playerId: 'p2', nickname: 'Bob', isBot: false, connected: true, isHost: false },
          ],
        });
        ws1.simulateServerMessage({
          type: 'GAME_VIEW',
          roomCode: 'RM99ZZ',
          gameId: 'reference-duel',
          playerId: 'p1',
          view: p1View,
          legalActions: p1Legal,
          outcome: null,
        });
      });

      expect(screen.getByTestId('game-room-code')).toHaveTextContent('RM99ZZ');
      expect(screen.getByTestId('game-board')).toBeInTheDocument();

      // Switch to solo -> ws1 closes cleanly
      rerender(
        <ReferenceDuelApp
          mode="solo"
          assetResolver={assetResolver}
          stringResolver={stringResolver}
          onOpenAssetManager={onOpenAssetManager}
        />,
      );
      expect(ws1.readyState).toBe(MockWebSocket.CLOSED);
      expect(screen.getByTestId('game-viewer-id')).toHaveTextContent('p1');

      // Switch back to online -> must open fresh unbound ws2 with cleared room & board state
      rerender(
        <ReferenceDuelApp
          mode="online"
          nickname="Alice"
          assetResolver={assetResolver}
          stringResolver={stringResolver}
          onOpenAssetManager={onOpenAssetManager}
        />,
      );

      expect(MockWebSocket.instances).toHaveLength(2);
      const ws2 = MockWebSocket.instances[1]!;
      expect(screen.getByTestId('game-room-code')).toHaveTextContent('NONE');
      expect(screen.getByTestId('game-viewer-id')).toHaveTextContent('-');
      expect(screen.getByTestId('game-phase')).toHaveTextContent('WAITING');
      expect(screen.queryByTestId('game-board')).toBeNull();
      expect(screen.getByTestId('game-online-status')).toHaveTextContent('CONNECTING');

      act(() => {
        ws2.simulateOpen();
      });
      expect(screen.getByTestId('game-online-status')).toHaveTextContent('CONNECTED');
      expect(ws2.sent).toHaveLength(0);
    } finally {
      Object.defineProperty(globalThis, 'WebSocket', { value: originalWs, configurable: true });
    }
  });

  it('renders DiceTray effects and Draw Card label from StringResolver token overrides without hardcoded RES/SHD', () => {
    const assetResolver = trackResolver(createAssetResolver(REFERENCE_DUEL_SLOTS, null));
    const stringResolver = createStringResolver(REFERENCE_DUEL_SLOTS.defaultStrings, {
      TOKEN_RES: 'Energy',
      TOKEN_SHD: 'Guard',
    });

    render(
      <ReferenceDuelApp
        mode="solo"
        assetResolver={assetResolver}
        stringResolver={stringResolver}
        onOpenAssetManager={vi.fn()}
      />,
    );

    expect(screen.getByTestId('game-draw-btn')).toHaveTextContent('Draw Card (1 Energy)');
    const tray = screen.getByTestId('dice-tray');
    expect(screen.getByTestId('dice-face-chip-DIE_1_FACE_1')).toHaveTextContent('+1 Energy');
    expect(screen.getByTestId('dice-face-chip-DIE_1_FACE_3')).toHaveTextContent('+2 Energy');
    expect(screen.getByTestId('dice-face-chip-DIE_1_FACE_5')).toHaveTextContent('+1 Guard');
    expect(screen.getByTestId('dice-face-chip-DIE_1_FACE_6')).toHaveTextContent(
      '+1 Energy, +1 Guard',
    );
    expect(tray.textContent).not.toMatch(/\b(RES|SHD)\b/);
  });
});
