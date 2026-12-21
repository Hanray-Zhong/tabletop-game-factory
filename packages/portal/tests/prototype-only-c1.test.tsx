import '@testing-library/jest-dom/vitest';
import React from 'react';
import {
  createMemoryPackStorage,
  type GameSlotsManifest,
  type MountedHandle,
  type PrototypeHostContext,
} from '@factory/asset-kit';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../src/App.js';
import type { PortalGameEntry } from '../src/game-registry.js';

const C1_UUID = '550e8400-e29b-41d4-a716-446655440000';

const C1_SLOTS: GameSlotsManifest = {
  gameId: C1_UUID,
  schemaVersion: 1,
  defaultStrings: {
    GAME_TITLE: '生态演练原型',
    CARD_01: '林地卡 01',
  },
  slots: [
    {
      slotId: 'CARD_01',
      assetType: 'card',
      aspectRatio: 0.644,
      allowedRenderModes: ['artwork-only', 'full-card'],
      placeholder: {
        label: '原占位标签',
        colorGroup: 'emerald',
        symbol: 'C01',
      },
    },
  ],
};

function makePrototypeOnlyGame(
  captured: PrototypeHostContext[],
): PortalGameEntry {
  return {
    gameId: C1_UUID,
    title: '生态演练原型',
    subtitle: '仅完成阶段 C1 灰盒原型的待审批游戏',
    playerRange: '2–5 人',
    rendererKind: 'canvas-2d',
    slots: C1_SLOTS,
    playtestScenarios: [
      {
        scenarioId: 'c1-opening',
        family: 'seeded-fast-forward',
        title: '开局演练',
        description: '验证首回合行动与视角切换',
      },
    ],
    minPlayers: 2,
    maxPlayers: 5,
    mountPrototype(
      container: HTMLElement,
      ctx: PrototypeHostContext,
    ): MountedHandle<PrototypeHostContext> {
      captured.push(ctx);
      const el = document.createElement('div');
      el.setAttribute('data-testid', 'c1-proto-mounted');
      el.textContent = `scenario=${ctx.playtestScenarioId ?? 'none'}`;
      container.appendChild(el);
      return {
        update(nextCtx) {
          captured.push(nextCtx);
          el.textContent = `scenario=${nextCtx.playtestScenarioId ?? 'none'}`;
        },
        unmount() {
          el.remove();
        },
      };
    },
  };
}

describe('Portal C1 prototype-only game support (P0-1)', () => {
  afterEach(() => {
    cleanup();
  });

  it('shows C1 prototype badge on shelf, disables play/room buttons, and keeps prototype/assets links active', () => {
    const captured: PrototypeHostContext[] = [];
    const game = makePrototypeOnlyGame(captured);
    render(
      <App
        games={[game]}
        storage={createMemoryPackStorage()}
        initialEntries={['/']}
        hostname="127.0.0.1"
        playtestScenariosEnabled
      />,
    );

    expect(screen.getByTestId(`shelf-prototype-only-${C1_UUID}`)).toHaveTextContent('原型开发中（C1）');
    expect(screen.getByTestId(`shelf-play-solo-${C1_UUID}`)).toBeDisabled();
    expect(screen.getByTestId(`shelf-create-room-${C1_UUID}`)).toBeDisabled();
    expect(screen.getByTestId(`shelf-prototype-${C1_UUID}`)).toHaveAttribute(
      'href',
      `/prototype/${C1_UUID}`,
    );
    expect(screen.getByTestId(`shelf-assets-${C1_UUID}`)).toHaveAttribute(
      'href',
      `/asset-manager/${C1_UUID}`,
    );
  });

  it('renders friendly C1 fallback on /games/:gameId when mountApp is absent', () => {
    const captured: PrototypeHostContext[] = [];
    const game = makePrototypeOnlyGame(captured);
    render(
      <App
        games={[game]}
        storage={createMemoryPackStorage()}
        initialEntries={[`/games/${C1_UUID}`]}
      />,
    );

    expect(screen.getByTestId('game-app-not-ready')).toBeInTheDocument();
    expect(screen.getByText('正式版应用尚未完成')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '前往 C1 灰盒原型' })).toHaveAttribute(
      'href',
      `/prototype/${C1_UUID}`,
    );
    expect(screen.getByRole('link', { name: '管理资源' })).toHaveAttribute(
      'href',
      `/asset-manager/${C1_UUID}`,
    );
  });

  it('forwards gated ?scenario= and diagnostics into PrototypeRoute and hides play link until C2', () => {
    const captured: PrototypeHostContext[] = [];
    const game = makePrototypeOnlyGame(captured);
    render(
      <App
        games={[game]}
        storage={createMemoryPackStorage()}
        initialEntries={[`/prototype/${C1_UUID}?scenario=c1-opening`]}
        hostname="127.0.0.1"
        playtestScenariosEnabled
      />,
    );

    expect(screen.getByTestId('c1-proto-mounted')).toHaveTextContent('scenario=c1-opening');
    expect(captured.some((c) => c.playtestScenarioId === 'c1-opening')).toBe(true);
    expect(screen.queryByRole('link', { name: '打开正式游戏' })).toBeNull();
    const shellEl = screen.getByTestId('prototype-viewport-shell');
    expect(shellEl.className).toContain('h-full');
    expect(shellEl.className).toContain('overflow-hidden');
    const hostEl = screen.getByTestId('prototype-host-container');
    expect(hostEl.className).toContain('overflow-hidden');
    expect(hostEl.className).toContain('flex-1');
    expect(hostEl.className).toContain('min-h-0');
    expect(hostEl.className).not.toMatch(/\bp-2\b/);
    expect(hostEl.firstElementChild).toHaveStyle({ width: '100%', height: '100%' });
  });

  it('omits browser-local-solo badge on server-hosted C1 prototype mods while keeping it on OPFS mods', () => {
    const captured: PrototypeHostContext[] = [];
    const serverC1Mod: PortalGameEntry = {
      ...makePrototypeOnlyGame(captured),
      gameId: 'server-c1-mod',
      isMod: true,
      modVersion: '0.1.0',
      modSource: 'server',
      onlineCapable: false,
    };
    const opfsC1Mod: PortalGameEntry = {
      ...makePrototypeOnlyGame(captured),
      gameId: 'opfs-c1-mod',
      isMod: true,
      modVersion: '0.1.0',
      modSource: 'opfs',
      onlineCapable: false,
    };
    render(
      <App
        games={[serverC1Mod, opfsC1Mod]}
        storage={createMemoryPackStorage()}
        initialEntries={['/']}
        hostname="127.0.0.1"
      />,
    );
    expect(screen.getByTestId('shelf-game-server-c1-mod').textContent).not.toContain('浏览器本地单人');
    expect(screen.getByTestId('shelf-game-opfs-c1-mod').textContent).toContain('浏览器本地单人');
  });

  it('excludes prototype-only games from room lobby selector and renders fallback slot preview in AssetManager', () => {
    const captured: PrototypeHostContext[] = [];
    const game = makePrototypeOnlyGame(captured);

    const { unmount } = render(
      <App
        games={[game]}
        storage={createMemoryPackStorage()}
        initialEntries={[`/rooms?game=${C1_UUID}`]}
      />,
    );
    const select = screen.getByTestId('room-create-game-select') as HTMLSelectElement;
    expect(Array.from(select.options).some((opt) => opt.value === C1_UUID)).toBe(false);
    expect(screen.getByTestId('room-prototype-only-notice')).toHaveTextContent('生态演练原型');
    unmount();

    render(
      <App
        games={[game]}
        storage={createMemoryPackStorage()}
        initialEntries={[`/asset-manager/${C1_UUID}`]}
      />,
    );
    expect(screen.getByTestId('am-preview-placeholder')).toHaveTextContent('林地卡 01');
    expect(screen.getByRole('link', { name: '前往 C1 灰盒原型' })).toHaveAttribute(
      'href',
      `/prototype/${C1_UUID}`,
    );
  });

  it('resets preselected playable game when SPA-navigating from playable ?game= to C1 ?game=', () => {
    const captured: PrototypeHostContext[] = [];
    const c1Game = makePrototypeOnlyGame(captured);
    const playableGame: PortalGameEntry = {
      ...makePrototypeOnlyGame(captured),
      gameId: 'playable-demo',
      title: '可玩演示',
      mountApp(container) {
        const el = document.createElement('div');
        container.appendChild(el);
        return {
          update() {},
          unmount() {
            el.remove();
          },
        };
      },
    };

    const NavTrigger: React.FC = () => {
      const navigate = useNavigate();
      return (
        <>
          <button
            type="button"
            data-testid="spa-nav-c1-room"
            onClick={() => navigate(`/rooms?game=${C1_UUID}`)}
          >
            go-c1
          </button>
          <button
            type="button"
            data-testid="spa-nav-bare-rooms"
            onClick={() => navigate('/rooms')}
          >
            go-bare
          </button>
        </>
      );
    };

    render(
      <MemoryRouter initialEntries={['/rooms?game=playable-demo']}>
        <NavTrigger />
        <App games={[playableGame, c1Game]} storage={createMemoryPackStorage()} />
      </MemoryRouter>,
    );
    const select = screen.getByTestId('room-create-game-select') as HTMLSelectElement;
    expect(select.value).toBe('playable-demo');

    fireEvent.click(screen.getByTestId('spa-nav-c1-room'));
    expect(select.value).toBe('');
    expect(screen.getByTestId('room-prototype-only-notice')).toHaveTextContent('生态演练原型');

    fireEvent.change(select, { target: { value: 'playable-demo' } });
    expect(select.value).toBe('playable-demo');
    fireEvent.click(screen.getByTestId('spa-nav-bare-rooms'));
    expect(select.value).toBe('');
  });
});
