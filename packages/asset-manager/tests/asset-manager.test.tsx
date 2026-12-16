import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  createMemoryPackStorage,
  decodeAndVerifyTgpPack,
  encodeTgpPack,
  generateMockPacks,
  validateSlotsManifest,
  type GameSlotsManifest,
} from '@factory/asset-kit';
import {
  REFERENCE_DUEL_SLOTS,
  renderReferenceDuelSlotPreview,
} from '@game/reference-duel-assets';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AssetManagerPage, type AssetManagerGameEntry } from '../src/index.js';

const SECOND_GAME_SLOTS: GameSlotsManifest = validateSlotsManifest({
  gameId: 'grid-skirmish',
  schemaVersion: 1,
  defaultStrings: {
    PLAYER_MAT_1: 'Player Mat',
    TILE_HEX_1: 'Forest Tile',
    MARKER_TURN: 'Turn Marker',
  },
  slots: [
    {
      slotId: 'PLAYER_MAT_1',
      assetType: 'player-board',
      aspectRatio: 1.5,
      allowedRenderModes: ['artwork-only'],
      placeholder: { label: 'Player Mat', colorGroup: 'slate', symbol: 'MAT' },
    },
    {
      slotId: 'TILE_HEX_1',
      assetType: 'tile',
      aspectRatio: 1,
      allowedRenderModes: ['artwork-only'],
      placeholder: { label: 'Forest Tile', colorGroup: 'emerald', symbol: 'TILE' },
    },
    {
      slotId: 'MARKER_TURN',
      assetType: 'marker',
      aspectRatio: 1,
      allowedRenderModes: ['artwork-only'],
      placeholder: { label: 'Turn Marker', colorGroup: 'amber', symbol: 'MRK' },
    },
  ],
});

const SAMPLE_GAMES: AssetManagerGameEntry[] = [
  {
    gameId: REFERENCE_DUEL_SLOTS.gameId,
    title: 'Reference Duel',
    slots: REFERENCE_DUEL_SLOTS,
    renderPreview: renderReferenceDuelSlotPreview,
  },
  {
    gameId: SECOND_GAME_SLOTS.gameId,
    title: 'Grid Skirmish',
    slots: SECOND_GAME_SLOTS,
    renderPreview: (_slotId, resolved, strings) => (
      <div
        data-slot-id={resolved.slot.slotId}
        data-render-mode={resolved.mode === 'placeholder' ? 'placeholder' : resolved.renderMode}
      >
        {strings.getRaw(resolved.slot.slotId) ?? resolved.slot.placeholder.label}
      </div>
    ),
  },
];

function createTinySvgFile(filename: string, label: string): File {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><text x="8" y="32">${label}</text></svg>`;
  return new File([svg], filename, { type: 'image/svg+xml' });
}

function createTinyPngFile(filename: string): File {
  const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
  return new File([bytes], filename, { type: 'image/png' });
}

function createArchiveFile(filename: string, bytes: Uint8Array): File {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new File([copy], filename, { type: 'application/zip' });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('@factory/asset-manager AssetManagerPage', () => {
  it('groups slots by all present asset types and switches between games cleanly', async () => {
    const user = userEvent.setup();
    const storage = createMemoryPackStorage();

    render(
      <AssetManagerPage
        games={SAMPLE_GAMES}
        initialGameId="reference-duel"
        storage={storage}
      />,
    );

    expect(screen.getByTestId('am-game-select')).toHaveValue('reference-duel');
    expect(screen.getByTestId('am-active-pack')).toHaveTextContent(/Placeholder \(None\)/i);

    for (const assetType of [
      'card',
      'dice-face',
      'icon',
      'token',
      'board-zone',
      'board',
      'background',
    ]) {
      expect(screen.getByTestId(`am-slot-group-${assetType}`)).toBeInTheDocument();
    }

    expect(screen.getByTestId('am-slot-item-CARD_01')).toBeInTheDocument();
    expect(screen.getByTestId('am-slot-item-DIE_1_FACE_1')).toBeInTheDocument();
    expect(screen.getByTestId('am-slot-item-BOARD_MAIN')).toBeInTheDocument();

    await user.selectOptions(screen.getByTestId('am-game-select'), 'grid-skirmish');
    expect(screen.getByTestId('am-slot-group-player-board')).toBeInTheDocument();
    expect(screen.getByTestId('am-slot-group-tile')).toBeInTheDocument();
    expect(screen.getByTestId('am-slot-group-marker')).toBeInTheDocument();
  });

  it('supports batch filename matching, crop controls, hotspot guides, string overrides, preview compare, activation and export', async () => {
    const user = userEvent.setup();
    const storage = createMemoryPackStorage();
    const onPackActivated = vi.fn();

    render(
      <AssetManagerPage
        games={SAMPLE_GAMES}
        initialGameId="reference-duel"
        storage={storage}
        onPackActivated={onPackActivated}
      />,
    );

    // 1. Batch upload matches case-insensitively by filename stem & reports unmatched files safely
    const batchInput = screen.getByTestId('am-batch-upload') as HTMLInputElement;
    await user.upload(batchInput, [
      createTinyPngFile('card_01.png'),
      createTinySvgFile('die_1_face_1.svg', 'Die 1'),
      createTinySvgFile('unmatched_mystery.svg', 'Unknown'),
    ]);

    await waitFor(() => {
      expect(screen.getByTestId('am-slot-group-card')).toHaveTextContent(/1\s*\/\s*6/);
    });
    expect(screen.getByTestId('am-slot-group-dice-face')).toHaveTextContent(/1\s*\/\s*6/);
    expect(screen.getByTestId('am-error-banner')).toHaveTextContent(/unmatched_mystery\.svg/);

    // 2. Select CARD_01, switch render mode to full-card, tweak crop zoom & offsets
    await user.click(screen.getByTestId('am-slot-item-CARD_01'));
    const cropEditor = screen.getByTestId('am-crop-editor');
    expect(cropEditor).toBeInTheDocument();
    expect(within(cropEditor).getByRole('img', { name: 'CARD_01' })).toBeInTheDocument();

    fireEvent.change(screen.getByTestId('am-crop-zoom'), { target: { value: '1.5' } });
    fireEvent.change(screen.getByTestId('am-crop-offset-x'), { target: { value: '0.2' } });
    fireEvent.change(screen.getByTestId('am-crop-offset-y'), { target: { value: '-0.1' } });

    await user.selectOptions(screen.getByTestId('am-render-mode-select'), 'full-card');
    expect(screen.getByTestId('am-render-mode-select')).toHaveValue('full-card');

    // Per-slot override can pin CARD_01 to artwork-only, then revert to follow pack default
    await user.selectOptions(screen.getByTestId('am-slot-render-mode-select'), 'artwork-only');
    await waitFor(() => {
      expect(
        screen.getByTestId('am-preview-packed').querySelector('[data-render-mode="artwork-only"]'),
      ).not.toBeNull();
    });
    await user.selectOptions(screen.getByTestId('am-slot-render-mode-select'), '');

    // 3. Edit CARD_01 string override with HTML special chars (must render plain text without double-escaping)
    const cardStringInput = screen.getByTestId('am-string-input-CARD_01') as HTMLInputElement;
    await user.clear(cardStringInput);
    await user.type(cardStringInput, 'Fire Strike <3> & "Power"');

    // Live PreviewCompare shows placeholder on left and packed full-card on right
    const placeholderSide = screen.getByTestId('am-preview-placeholder');
    const packedSide = screen.getByTestId('am-preview-packed');
    expect(placeholderSide).toHaveTextContent('Card 01: Direct Strike');
    expect(placeholderSide.querySelector('[data-render-mode="placeholder"]')).not.toBeNull();

    const packedCard = packedSide.querySelector('[data-slot-id="CARD_01"]');
    expect(packedCard).not.toBeNull();
    expect(packedCard?.getAttribute('data-render-mode')).toBe('full-card');
    expect(packedCard?.getAttribute('aria-label')).toContain('Fire Strike <3> & "Power"');
    expect(packedSide.innerHTML).not.toContain('&amp;lt;');

    // Switch back to artwork-only and verify live preview reflects artwork-only + plain text
    await user.selectOptions(screen.getByTestId('am-render-mode-select'), 'artwork-only');
    await waitFor(() => {
      expect(
        screen.getByTestId('am-preview-packed').querySelector('[data-render-mode="artwork-only"]'),
      ).not.toBeNull();
    });
    expect(screen.getByTestId('am-preview-packed')).toHaveTextContent(
      'Fire Strike <3> & "Power"',
    );

    // Switch back to full-card for activation
    await user.selectOptions(screen.getByTestId('am-render-mode-select'), 'full-card');

    // 4. Select BOARD_MAIN & upload via single-slot upload; hotspot guide overlay must appear
    await user.click(screen.getByTestId('am-slot-item-BOARD_MAIN'));
    const slotUploadInput = screen.getByTestId('am-slot-upload') as HTMLInputElement;
    await user.upload(slotUploadInput, createTinySvgFile('board_art.svg', 'Main Board Art'));

    const hotspotOverlay = await screen.findByTestId('am-hotspot-overlay');
    expect(hotspotOverlay).toHaveTextContent(/Frontline Zone/);
    expect(hotspotOverlay).toHaveTextContent(/Reserve Zone/);

    // 5. Name pack and click one-click direct install & activate
    const packNameInput = screen.getByTestId('am-pack-name-input');
    await user.clear(packNameInput);
    await user.type(packNameInput, 'Heroic Duel Pack');
    await user.click(screen.getByTestId('am-activate-btn'));

    await waitFor(async () => {
      const active = await storage.getActivePack('reference-duel');
      expect(active).not.toBeNull();
      expect(active?.manifest.name).toBe('Heroic Duel Pack');
    });

    const activePack = await storage.getActivePack('reference-duel');
    expect(activePack).not.toBeNull();
    expect(activePack?.manifest.defaultRenderMode).toBe('full-card');
    expect(activePack?.strings.CARD_01).toBe('Fire Strike <3> & "Power"');
    expect(activePack?.images.CARD_01).toBeDefined();
    expect(activePack?.images.CARD_01?.cropMeta?.scale).toBeCloseTo(1.5, 2);
    expect(activePack?.images.BOARD_MAIN).toBeDefined();

    const activePackId = activePack!.manifest.packId;
    expect(onPackActivated).toHaveBeenCalledWith('reference-duel', activePackId);
    expect(screen.getByTestId('am-active-pack')).toHaveTextContent('Heroic Duel Pack');
    expect(screen.getByTestId(`am-installed-pack-${activePackId}`)).toBeInTheDocument();
    expect(screen.getByTestId(`am-select-pack-${activePackId}`)).toBeInTheDocument();

    // 6. Export .tgp creates and cleanly revokes a Blob URL
    const originalCreate = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
    const originalRevoke = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
    const createUrlMock = vi.fn(() => 'blob:mock-export-url');
    const revokeUrlMock = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { value: createUrlMock, configurable: true });
    Object.defineProperty(URL, 'revokeObjectURL', { value: revokeUrlMock, configurable: true });
    const anchorClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});

    try {
      await user.click(screen.getByTestId('am-export-tgp'));
      expect(createUrlMock).toHaveBeenCalledTimes(1);
      expect(anchorClickSpy).toHaveBeenCalledTimes(1);
      await waitFor(() => {
        expect(revokeUrlMock).toHaveBeenCalledWith('blob:mock-export-url');
      });
    } finally {
      if (originalCreate) Object.defineProperty(URL, 'createObjectURL', originalCreate);
      else Reflect.deleteProperty(URL, 'createObjectURL');
      if (originalRevoke) Object.defineProperty(URL, 'revokeObjectURL', originalRevoke);
      else Reflect.deleteProperty(URL, 'revokeObjectURL');
    }
  });

  it('imports valid .tgp, preserves existing active pack on corrupted/wrong-game .tgp, switches packs, and falls back to placeholder on uninstall', async () => {
    const user = userEvent.setup();
    const storage = createMemoryPackStorage();
    const onPackActivated = vi.fn();
    const mocks = await generateMockPacks(REFERENCE_DUEL_SLOTS);
    const otherMocks = await generateMockPacks(SECOND_GAME_SLOTS);

    // Pre-seed one valid pack active
    const initialSummary = await storage.importPack(mocks.artworkOnly, 'reference-duel', 1, {
      activate: true,
    });

    render(
      <AssetManagerPage
        games={SAMPLE_GAMES}
        initialGameId="reference-duel"
        storage={storage}
        onPackActivated={onPackActivated}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('am-active-pack')).toHaveTextContent(initialSummary.name);
    });

    // 1. Upload corrupted ZIP -> error banner shown & existing active pack remains intact
    const importInput = screen.getByTestId('am-import-tgp') as HTMLInputElement;
    await user.upload(
      importInput,
      createArchiveFile('broken.tgp', new Uint8Array([1, 2, 3, 4, 5])),
    );

    await waitFor(() => {
      expect(screen.getByTestId('am-error-banner')).toHaveTextContent(/INVALID_ZIP/);
    });
    expect((await storage.getActivePack('reference-duel'))?.manifest.packId).toBe(
      initialSummary.packId,
    );
    expect(screen.getByTestId('am-active-pack')).toHaveTextContent(initialSummary.name);

    // 2. Upload checksum-tampered .tgp -> error banner shown & active pack untouched
    const tamperedDecoded = await decodeAndVerifyTgpPack(mocks.fullCard, 'reference-duel', 1);
    tamperedDecoded.manifest.slotMappings.CARD_01!.sha256 = '0'.repeat(64);
    const tamperedBytes = encodeTgpPack(tamperedDecoded);
    await user.upload(importInput, createArchiveFile('tampered.tgp', tamperedBytes));

    await waitFor(() => {
      expect(screen.getByTestId('am-error-banner')).toHaveTextContent(/CHECKSUM_MISMATCH/);
    });
    expect((await storage.getActivePack('reference-duel'))?.manifest.packId).toBe(
      initialSummary.packId,
    );

    // 3. Upload cross-game .tgp -> error banner shown & active pack untouched
    await user.upload(importInput, createArchiveFile('wrong-game.tgp', otherMocks.artworkOnly));
    await waitFor(() => {
      expect(screen.getByTestId('am-error-banner')).toHaveTextContent(/GAME_ID_MISMATCH/);
    });
    expect((await storage.getActivePack('reference-duel'))?.manifest.packId).toBe(
      initialSummary.packId,
    );

    // 4. Import valid partial50 .tgp -> switches active pack & shows placeholder fallback on omitted slot
    await user.upload(importInput, createArchiveFile('partial50.tgp', mocks.partial50));
    await waitFor(() => {
      expect(screen.getByTestId('am-active-pack')).toHaveTextContent('Mock Partial-50');
    });
    expect(screen.queryByTestId('am-error-banner')).not.toBeInTheDocument();

    // Select omitted slot DIE_1_FACE_6 -> packed side falls back to placeholder
    await user.click(screen.getByTestId('am-slot-item-DIE_1_FACE_6'));
    expect(
      within(screen.getByTestId('am-preview-packed')).queryByRole('img'),
    ).toBeInTheDocument();
    expect(
      screen.getByTestId('am-preview-packed').querySelector('[data-render-mode="placeholder"]'),
    ).not.toBeNull();

    // 5. Switch back to initial artworkOnly pack via installed pack selector
    await user.click(screen.getByTestId(`am-select-pack-${initialSummary.packId}`));
    await waitFor(() => {
      expect(screen.getByTestId('am-active-pack')).toHaveTextContent(initialSummary.name);
    });
    expect(onPackActivated).toHaveBeenCalledWith('reference-duel', initialSummary.packId);
    expect(
      screen.getByTestId('am-preview-packed').querySelector('[data-render-mode="artwork-only"]'),
    ).not.toBeNull();

    // 6. Uninstall active pack -> storage activePack is null, UI shows Placeholder (None), callback fired
    await user.click(screen.getByTestId('am-uninstall-btn'));
    await waitFor(async () => {
      expect(await storage.getActivePack('reference-duel')).toBeNull();
    });
    expect(screen.getByTestId('am-active-pack')).toHaveTextContent(/Placeholder \(None\)/i);
    expect(onPackActivated).toHaveBeenLastCalledWith('reference-duel', null);
    expect(
      screen.getByTestId('am-preview-packed').querySelector('[data-render-mode="placeholder"]'),
    ).not.toBeNull();
  });
});
