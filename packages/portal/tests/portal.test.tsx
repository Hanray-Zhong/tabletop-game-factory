import React from 'react';
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  createMemoryPackStorage,
  generateMockPacks,
  validateSlotsManifest,
  type PackStorage,
} from '@factory/asset-kit';
import {
  REFERENCE_DUEL_SLOTS,
  mountReferenceDuelSlotPreview,
} from '@game/reference-duel-assets';
import { ReferenceDuelPrototype } from '@game/reference-duel-prototype';
import { REFERENCE_DUEL_PUBLIC_SUMMARY } from '@game/reference-duel-rules';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App.js';
import { GameRoute } from '../src/GameRoute.js';
import { getPortalGame, type PortalGameEntry } from '../src/game-registry.js';

function createArchiveFile(filename: string, bytes: Uint8Array): File {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new File([copy], filename, { type: 'application/zip' });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('@factory/portal Single-Origin SPA', () => {
  it('routes across /, /prototype/reference-duel, /asset-manager/reference-duel, and /games/reference-duel sharing one PackStorage under React.StrictMode', async () => {
    const user = userEvent.setup();
    const storage = createMemoryPackStorage();
    const mocks = await generateMockPacks(REFERENCE_DUEL_SLOTS);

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
            <App storage={storage} />
          </MemoryRouter>
        </React.StrictMode>,
      );

      // 1. Lobby displays Reference Duel & placeholder state
      expect(screen.getByTestId('portal-lobby')).toBeInTheDocument();
      expect(screen.getByTestId('lobby-game-reference-duel')).toBeInTheDocument();

      // 2. Navigate to C1 Prototype
      await user.click(screen.getByTestId('lobby-prototype-reference-duel'));
      expect(screen.getByTestId('prototype-phase')).toBeInTheDocument();

      // 3. Navigate to Asset Manager and import artworkOnly .tgp pack
      await user.click(screen.getByTestId('nav-asset-manager'));
      const importInput = screen.getByTestId('am-import-tgp') as HTMLInputElement;
      await user.upload(importInput, createArchiveFile('artwork.tgp', mocks.artworkOnly));

      await waitFor(() => {
        expect(screen.getByTestId('am-active-pack')).toHaveTextContent('Mock Artwork-Only');
      });

      // 4. Navigate to /games/reference-duel -> immediately sees active pack & live StrictMode ObjectURLs
      await user.click(screen.getByTestId('nav-play-reference-duel'));

      await waitFor(() => {
        expect(screen.getByTestId('game-active-pack-badge')).toHaveTextContent(
          'mock-reference-duel-artwork-only',
        );
      });

      const artworkImages = screen.getAllByTestId('card-artwork-img');
      expect(artworkImages.length).toBeGreaterThanOrEqual(1);
      expect(liveUrls.has(artworkImages[0]!.getAttribute('src') ?? '')).toBe(true);

      // 5. Open in-game Asset Manager drawer, uninstall active pack -> live client reverts to Placeholder
      await user.click(screen.getByTestId('game-open-asset-manager'));
      expect(screen.getByTestId('in-game-asset-drawer')).toBeInTheDocument();

      await user.click(screen.getByTestId('am-uninstall-btn'));
      await waitFor(async () => {
        expect(await storage.getActivePack('reference-duel')).toBeNull();
      });

      await user.click(screen.getByTestId('close-asset-drawer'));
      await waitFor(() => {
        expect(screen.getByTestId('game-active-pack-badge')).toHaveTextContent(/Placeholder|占位/i);
      });
    } finally {
      if (originalCreate) Object.defineProperty(URL, 'createObjectURL', originalCreate);
      else Reflect.deleteProperty(URL, 'createObjectURL');
      if (originalRevoke) Object.defineProperty(URL, 'revokeObjectURL', originalRevoke);
      else Reflect.deleteProperty(URL, 'revokeObjectURL');
    }
  });

  it('switches across games on GameRoute without GAME_ID_MISMATCH crash and falls back cleanly on rejected storage calls', async () => {
    const user = userEvent.setup();
    const storage = createMemoryPackStorage();
    const refMocks = await generateMockPacks(REFERENCE_DUEL_SLOTS);
    await storage.importPack(refMocks.artworkOnly, 'reference-duel', 1, { activate: true });

    const secondGameSlots = validateSlotsManifest({
      gameId: 'second-game',
      schemaVersion: 2,
      defaultStrings: {
        SECOND_ONLY_SLOT: 'Second Game Relic',
      },
      slots: [
        {
          slotId: 'SECOND_ONLY_SLOT',
          assetType: 'card',
          aspectRatio: 0.714,
          allowedRenderModes: ['artwork-only'],
          placeholder: { label: 'Second Relic', colorGroup: 'emerald', symbol: 'SR' },
        },
      ],
    });
    const secondMocks = await generateMockPacks(secondGameSlots);
    await storage.importPack(secondMocks.artworkOnly, 'second-game', 2, { activate: true });

    const secondGameEntry: PortalGameEntry = {
      gameId: 'second-game',
      title: 'Second Game',
      subtitle: 'Second test game',
      playerRange: '2 Players',
      slots: secondGameSlots,
      publicSummary: REFERENCE_DUEL_PUBLIC_SUMMARY,
      mountSlotPreview: mountReferenceDuelSlotPreview,
      PrototypeComponent: ReferenceDuelPrototype,
      AppComponent: ({ assetResolver, stringResolver }) => {
        const resolved = assetResolver.resolve('SECOND_ONLY_SLOT');
        return (
          <div data-testid="second-game-app">
            <span data-testid="second-game-pack">{assetResolver.getActivePackMeta()?.packId ?? 'placeholder'}</span>
            <span data-testid="second-game-mode">{resolved.mode}</span>
            <span data-testid="second-game-label">{stringResolver.resolve('SECOND_ONLY_SLOT')}</span>
          </div>
        );
      },
    };

    const resolveGame = (id: string | undefined): PortalGameEntry | null =>
      id === 'second-game' ? secondGameEntry : getPortalGame(id);

    render(
      <MemoryRouter initialEntries={['/games/reference-duel']}>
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
                  storage={storage}
                  packRefreshKey={0}
                  onPackChanged={vi.fn()}
                  resolveGame={resolveGame}
                />
              }
            />
          </Routes>
        </div>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('game-active-pack-badge')).toHaveTextContent(
        'mock-reference-duel-artwork-only',
      );
    });

    // Switch immediately to second-game while reference-duel pack was active: no GAME_ID_MISMATCH or Unknown slot
    await user.click(screen.getByTestId('switch-to-second-game'));
    expect(screen.getByTestId('second-game-app')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByTestId('second-game-pack')).toHaveTextContent('mock-second-game-artwork-only');
    });
    expect(screen.getByTestId('second-game-label')).toHaveTextContent('[MOCK] Second Game Relic');

    // Switch back to reference-duel cleanly
    await user.click(screen.getByTestId('switch-to-ref-duel'));
    await waitFor(() => {
      expect(screen.getByTestId('game-active-pack-badge')).toHaveTextContent(
        'mock-reference-duel-artwork-only',
      );
    });
    cleanup();

    // Verify rejected storage.listPacks / storage.getActivePack fall back cleanly to placeholder
    const failingStorage: PackStorage = {
      importPack: vi.fn().mockRejectedValue(new Error('IDB offline')),
      listPacks: vi.fn().mockRejectedValue(new Error('IDB offline')),
      getActivePack: vi.fn().mockRejectedValue(new Error('IDB offline')),
      getActivePackId: vi.fn().mockRejectedValue(new Error('IDB offline')),
      setActivePack: vi.fn().mockRejectedValue(new Error('IDB offline')),
      deletePack: vi.fn().mockRejectedValue(new Error('IDB offline')),
    };

    render(
      <MemoryRouter initialEntries={['/']}>
        <App storage={failingStorage} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('lobby-game-reference-duel')).toHaveTextContent(/Placeholder \(None\)/i);
    });

    await user.click(screen.getByTestId('lobby-play-solo-reference-duel'));
    expect(screen.getByTestId('reference-duel-app')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByTestId('game-active-pack-badge')).toHaveTextContent(/Placeholder|占位/i);
    });
  });
});
