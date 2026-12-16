import React from 'react';
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryPackStorage, generateMockPacks } from '@factory/asset-kit';
import { REFERENCE_DUEL_SLOTS } from '@game/reference-duel-assets';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App.js';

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
        expect(screen.getByTestId('game-active-pack-badge')).toHaveTextContent(/Placeholder/i);
      });
    } finally {
      if (originalCreate) Object.defineProperty(URL, 'createObjectURL', originalCreate);
      else Reflect.deleteProperty(URL, 'createObjectURL');
      if (originalRevoke) Object.defineProperty(URL, 'revokeObjectURL', originalRevoke);
      else Reflect.deleteProperty(URL, 'revokeObjectURL');
    }
  });
});
