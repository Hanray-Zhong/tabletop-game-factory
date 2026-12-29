import React from 'react';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  ASSET_TYPES,
  LocalApiStorageError,
  createMemoryPackStorage,
  createStringResolver,
  createTgpPackData,
  decodeAndVerifyTgpPack,
  encodeTgpPack,
  generateMockPacks,
  validateSlotsManifest,
  type GameSlotsManifest,
  type MountedHandle,
  type SlotPreviewContext,
} from '@factory/asset-kit';
import {
  REFERENCE_DUEL_SLOTS,
  mountReferenceDuelSlotPreview,
} from '@game/reference-duel-assets';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ASSET_TYPE_LABELS,
  AssetManagerPage,
  CropAlignEditor,
  PreviewCompare,
  type AssetManagerGameEntry,
} from '../src/index.js';

const textEncoder = new TextEncoder();

function mountSimpleTextSlotPreview(
  container: HTMLElement,
  initialCtx: SlotPreviewContext,
): MountedHandle<SlotPreviewContext> {
  const node = document.createElement('div');
  const apply = (ctx: SlotPreviewContext) => {
    node.setAttribute('data-slot-id', ctx.resolved.slot.slotId);
    node.setAttribute(
      'data-render-mode',
      ctx.resolved.mode === 'placeholder' ? 'placeholder' : ctx.resolved.renderMode,
    );
    node.textContent = ctx.strings.getRaw(ctx.resolved.slot.slotId) ?? ctx.resolved.slot.placeholder.label;
  };
  apply(initialCtx);
  container.appendChild(node);
  return {
    update(nextCtx) {
      apply(nextCtx);
    },
    unmount() {
      node.remove();
    },
  };
}

function buildValidGlbWithPayload(binPayload: Uint8Array): Uint8Array<ArrayBuffer> {
  const jsonBytes = textEncoder.encode(
    JSON.stringify({
      asset: { version: '2.0' },
      buffers: [{ byteLength: binPayload.byteLength }],
    }),
  );
  const paddedJsonLen = Math.ceil(jsonBytes.byteLength / 4) * 4;
  const paddedBinLen = Math.ceil(binPayload.byteLength / 4) * 4;
  const totalLen = 12 + 8 + paddedJsonLen + 8 + paddedBinLen;
  const out = new Uint8Array(totalLen);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, totalLen, true);
  view.setUint32(12, paddedJsonLen, true);
  view.setUint32(16, 0x4e4f534a, true);
  out.set(jsonBytes, 20);
  for (let i = jsonBytes.byteLength; i < paddedJsonLen; i += 1) {
    out[20 + i] = 0x20;
  }
  const binHeaderOffset = 20 + paddedJsonLen;
  view.setUint32(binHeaderOffset, paddedBinLen, true);
  view.setUint32(binHeaderOffset + 4, 0x004e4942, true);
  out.set(binPayload, binHeaderOffset + 8);
  return out;
}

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
    title: '参考对决',
    slots: REFERENCE_DUEL_SLOTS,
    mountSlotPreview: mountReferenceDuelSlotPreview,
  },
  {
    gameId: SECOND_GAME_SLOTS.gameId,
    title: '棋盘遭遇战',
    slots: SECOND_GAME_SLOTS,
    mountSlotPreview: mountSimpleTextSlotPreview,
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
    expect(screen.getByTestId('am-active-pack')).toHaveTextContent(/占位/);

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
    await waitFor(() => {
      expect(placeholderSide).toHaveTextContent('卡牌 01');
    });
    expect(placeholderSide).toHaveTextContent('费用 2 资源：造成 3 点攻击伤害');
    expect(placeholderSide.querySelector('[data-render-mode="placeholder"]')).not.toBeNull();

    await waitFor(() => {
      const packedCard = packedSide.querySelector('[data-slot-id="CARD_01"]');
      expect(packedCard).not.toBeNull();
      expect(packedCard?.getAttribute('data-render-mode')).toBe('full-card');
      expect(packedCard?.getAttribute('aria-label')).toContain('Fire Strike <3> & "Power"');
    });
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
    expect(hotspotOverlay).toHaveTextContent(/前线区/);
    expect(hotspotOverlay).toHaveTextContent(/后备区/);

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
      await waitFor(() => {
        expect(createUrlMock).toHaveBeenCalledTimes(1);
        expect(anchorClickSpy).toHaveBeenCalledTimes(1);
        expect(revokeUrlMock).toHaveBeenCalledWith('blob:mock-export-url');
      });
    } finally {
      if (originalCreate) Object.defineProperty(URL, 'createObjectURL', originalCreate);
      else Reflect.deleteProperty(URL, 'createObjectURL');
      if (originalRevoke) Object.defineProperty(URL, 'revokeObjectURL', originalRevoke);
      else Reflect.deleteProperty(URL, 'revokeObjectURL');
    }
  }, 15_000);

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

    // 6. Uninstall active pack -> storage activePack is null, UI shows 占位状态, callback fired
    await user.click(screen.getByTestId('am-uninstall-btn'));
    await waitFor(async () => {
      expect(await storage.getActivePack('reference-duel')).toBeNull();
    });
    expect(screen.getByTestId('am-active-pack')).toHaveTextContent(/占位/);
    expect(onPackActivated).toHaveBeenLastCalledWith('reference-duel', null);
    await waitFor(() => {
      expect(
        screen.getByTestId('am-preview-packed').querySelector('[data-render-mode="placeholder"]'),
      ).not.toBeNull();
    });
  }, 15_000);

  it('resets draft zoom to 1 for reloaded baked raster .tgp while restoring SVG crop and exact CSS translate math', async () => {
    const user = userEvent.setup();
    const storage = createMemoryPackStorage();

    // Pre-seed a pack containing a baked PNG (cropMeta.scale = 1.5) and an unbaked SVG (cropMeta.scale = 2)
    const bakedPack = await createTgpPackData({
      packId: 'baked-raster-pack',
      gameId: 'reference-duel',
      schemaVersion: 1,
      name: 'Baked Raster Pack',
      version: '1.0.0',
      defaultRenderMode: 'artwork-only',
      entries: [
        {
          slotId: 'CARD_01',
          mimeType: 'image/png',
          bytes: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
          cropMeta: { x: 0.1667, y: 0.1667, width: 0.6667, height: 0.6667, scale: 1.5 },
        },
        {
          slotId: 'CARD_02',
          mimeType: 'image/svg+xml',
          bytes: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"></svg>'),
          cropMeta: { x: 0.5, y: 0.25, width: 0.5, height: 0.5, scale: 2 },
        },
      ],
    });
    await storage.importPack(encodeTgpPack(bakedPack), 'reference-duel', 1, { activate: true });

    render(
      <AssetManagerPage
        games={SAMPLE_GAMES}
        initialGameId="reference-duel"
        storage={storage}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('am-active-pack')).toHaveTextContent('Baked Raster Pack');
    });

    // Important #1: baked PNG resets draft zoom to 1 (prevents double-zooming already cropped raster bytes)
    const cropEditor = screen.getByTestId('am-crop-editor');
    expect(screen.getByTestId('am-crop-zoom')).toHaveValue('1');
    const card1Img = await within(cropEditor).findByRole('img', { name: 'CARD_01' });
    expect(card1Img.style.transform).toBe('scale(1) translate(0%, 0%)');

    // Important #2: changing offsetX/offsetY at zoom=1 keeps 0% translation; zoom=2 & offsetX=0.5 produces scale(2) translate(-25%, 0%)
    fireEvent.change(screen.getByTestId('am-crop-offset-x'), { target: { value: '0.4' } });
    fireEvent.change(screen.getByTestId('am-crop-offset-y'), { target: { value: '-0.3' } });
    expect(within(cropEditor).getByRole('img', { name: 'CARD_01' }).style.transform).toBe(
      'scale(1) translate(0%, 0%)',
    );

    fireEvent.change(screen.getByTestId('am-crop-zoom'), { target: { value: '2' } });
    fireEvent.change(screen.getByTestId('am-crop-offset-x'), { target: { value: '0.5' } });
    fireEvent.change(screen.getByTestId('am-crop-offset-y'), { target: { value: '0' } });
    expect(within(cropEditor).getByRole('img', { name: 'CARD_01' }).style.transform).toBe(
      'scale(2) translate(-25%, 0%)',
    );

    // SVG entry restores non-default crop adjustment cleanly
    await user.click(screen.getByTestId('am-slot-item-CARD_02'));
    expect(screen.getByTestId('am-crop-zoom')).toHaveValue('2');
    const card2Img = await within(cropEditor).findByRole('img', { name: 'CARD_02' });
    expect(card2Img.style.transform).toBe('scale(2) translate(-25%, 0%)');
  });

  it('flushes pending async Canvas crops before activation and ignores stale out-of-order completions', async () => {
    const user = userEvent.setup();
    const storage = createMemoryPackStorage();

    // Stub Canvas 2D + Image + URL.createObjectURL to simulate controllable async toBlob completions
    let blobCallIndex = 0;
    const pendingBlobs: Array<(bytes: Uint8Array<ArrayBuffer>) => void> = [];
    const originalImage = globalThis.Image;
    const originalGetContext = HTMLCanvasElement.prototype.getContext;
    const originalToBlob = HTMLCanvasElement.prototype.toBlob;
    const originalCreateUrl = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
    const originalRevokeUrl = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');

    class MockImage {
      naturalWidth = 400;
      naturalHeight = 560;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => {
          this.onload?.();
        });
      }
    }

    Object.defineProperty(globalThis, 'Image', { value: MockImage, configurable: true });
    Object.defineProperty(URL, 'createObjectURL', {
      value: vi.fn(() => 'blob:canvas-input'),
      configurable: true,
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      value: vi.fn(),
      configurable: true,
    });
    HTMLCanvasElement.prototype.getContext = vi.fn(() => ({
      clearRect: vi.fn(),
      drawImage: vi.fn(),
    })) as unknown as typeof HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.toBlob = vi.fn(function (
      this: HTMLCanvasElement,
      callback: BlobCallback,
    ) {
      const idx = ++blobCallIndex;
      if (idx === 1) {
        // Initial upload normalization completes immediately
        callback(new Blob([new Uint8Array([10, 10, 10])], { type: 'image/webp' }));
        return;
      }
      pendingBlobs.push((bytes) => {
        callback(new Blob([bytes], { type: 'image/webp' }));
      });
    });

    try {
      render(
        <AssetManagerPage
          games={SAMPLE_GAMES}
          initialGameId="reference-duel"
          storage={storage}
        />,
      );

      await user.upload(screen.getByTestId('am-slot-upload'), createTinyPngFile('card_01.png'));
      await waitFor(() => expect(blobCallIndex).toBe(1));

      // Trigger slow crop #1 (zoom = 1.5), then fast crop #2 (zoom = 2.0)
      fireEvent.change(screen.getByTestId('am-crop-zoom'), { target: { value: '1.5' } });
      fireEvent.change(screen.getByTestId('am-crop-zoom'), { target: { value: '2' } });
      await waitFor(() => expect(pendingBlobs.length).toBe(2));

      // Resolve crop #2 first, then resolve stale crop #1 out of order
      pendingBlobs[1]!(new Uint8Array([20, 20, 20]));
      pendingBlobs[0]!(new Uint8Array([15, 15, 15]));
      await new Promise((r) => setTimeout(r, 10));

      // Trigger crop #3 (zoom = 2.5) and click Activate immediately before toBlob resolves!
      fireEvent.change(screen.getByTestId('am-crop-zoom'), { target: { value: '2.5' } });
      await waitFor(() => expect(pendingBlobs.length).toBe(3));

      const activatePromise = user.click(screen.getByTestId('am-activate-btn'));
      // Resolve crop #3 AND flushDraftNormalization's deterministic normalization call
      await waitFor(() => expect(pendingBlobs.length).toBeGreaterThanOrEqual(4));
      for (let i = 2; i < pendingBlobs.length; i += 1) {
        pendingBlobs[i]!(new Uint8Array([25, 25, 25]));
      }
      await activatePromise;

      await waitFor(async () => {
        const active = await storage.getActivePack('reference-duel');
        expect(active).not.toBeNull();
        expect(active?.images.CARD_01?.cropMeta?.scale).toBeCloseTo(2.5, 2);
        expect(Array.from(active?.images.CARD_01?.bytes ?? [])).toEqual([25, 25, 25]);
      });
    } finally {
      Object.defineProperty(globalThis, 'Image', { value: originalImage, configurable: true });
      HTMLCanvasElement.prototype.getContext = originalGetContext;
      HTMLCanvasElement.prototype.toBlob = originalToBlob;
      if (originalCreateUrl) Object.defineProperty(URL, 'createObjectURL', originalCreateUrl);
      else Reflect.deleteProperty(URL, 'createObjectURL');
      if (originalRevokeUrl) Object.defineProperty(URL, 'revokeObjectURL', originalRevokeUrl);
      else Reflect.deleteProperty(URL, 'revokeObjectURL');
    }
  });

  it('keeps PreviewCompare ObjectURLs live under React.StrictMode and preserves dirty draft on games prop re-render + catches batch read errors', async () => {
    const user = userEvent.setup();
    const storage = createMemoryPackStorage();
    const mocks = await generateMockPacks(REFERENCE_DUEL_SLOTS);
    await storage.importPack(mocks.artworkOnly, 'reference-duel', 1, { activate: true });

    const originalCreate = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
    const originalRevoke = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
    let nextUrlId = 0;
    const liveUrls = new Set<string>();
    Object.defineProperty(URL, 'createObjectURL', {
      value: vi.fn(() => {
        const url = `blob:strict-${++nextUrlId}`;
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
      // Directly mount PreviewCompare under StrictMode with a non-null pack so initial double-invoke exercises mount -> dispose -> remount
      const decodedPack = await decodeAndVerifyTgpPack(mocks.artworkOnly, 'reference-duel', 1);
      const { unmount: unmountPreview } = render(
        <React.StrictMode>
          <PreviewCompare
            game={SAMPLE_GAMES[0]!}
            selectedSlotId="CARD_01"
            previewPack={decodedPack}
            isDraftDirty={false}
          />
        </React.StrictMode>,
      );

      await waitFor(() => {
        const img = screen.getByTestId('am-preview-packed').querySelector('img');
        expect(img).not.toBeNull();
        expect(liveUrls.has(img!.getAttribute('src') ?? '')).toBe(true);
      });
      unmountPreview();

      const { rerender } = render(
        <React.StrictMode>
          <AssetManagerPage
            games={SAMPLE_GAMES.map((g) => ({ ...g }))}
            initialGameId="reference-duel"
            storage={storage}
          />
        </React.StrictMode>,
      );

      await waitFor(() => {
        const img = screen.getByTestId('am-preview-packed').querySelector('img');
        expect(img).not.toBeNull();
        expect(liveUrls.has(img!.getAttribute('src') ?? '')).toBe(true);
      });

      // Important #5a: selecting slot + editing draft survives re-render with fresh games array reference
      await user.click(screen.getByTestId('am-slot-item-CARD_02'));
      expect(screen.getByTestId('am-slot-item-CARD_02')).toHaveAttribute('aria-pressed', 'true');
      const card2Input = screen.getByTestId('am-string-input-CARD_02');
      await user.clear(card2Input);
      await user.type(card2Input, 'Unsaved Shield Override');

      rerender(
        <React.StrictMode>
          <AssetManagerPage
            games={SAMPLE_GAMES.map((g) => ({ ...g }))}
            initialGameId="reference-duel"
            storage={storage}
          />
        </React.StrictMode>,
      );

      expect(screen.getByTestId('am-slot-item-CARD_02')).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByTestId('am-string-input-CARD_02')).toHaveValue('Unsaved Shield Override');

      // Important #5b: failing File read in am-batch-upload surfaces cleanly in am-error-banner
      const failingFile = createTinyPngFile('CARD_03.png');
      Object.defineProperty(failingFile, 'arrayBuffer', {
        value: vi.fn().mockRejectedValue(new Error('Corrupt file stream')),
      });
      await user.upload(screen.getByTestId('am-batch-upload'), failingFile);

      await waitFor(() => {
        expect(screen.getByTestId('am-error-banner')).toHaveTextContent('Corrupt file stream');
      });
    } finally {
      if (originalCreate) Object.defineProperty(URL, 'createObjectURL', originalCreate);
      else Reflect.deleteProperty(URL, 'createObjectURL');
      if (originalRevoke) Object.defineProperty(URL, 'revokeObjectURL', originalRevoke);
      else Reflect.deleteProperty(URL, 'revokeObjectURL');
    }
  });

  it('surfaces initial PackStorage load rejection in am-error-banner without unhandled rejection', async () => {
    const storage = createMemoryPackStorage();
    vi.spyOn(storage, 'listPacks').mockRejectedValue(new Error('IndexedDB initialization denied'));

    render(
      <AssetManagerPage
        games={SAMPLE_GAMES}
        initialGameId="reference-duel"
        storage={storage}
      />,
    );

    const banner = await screen.findByTestId('am-error-banner');
    expect(banner).toHaveTextContent('IndexedDB initialization denied');
    expect(screen.getByTestId('am-active-pack')).toHaveTextContent(/占位/);
  });

  it('renders 100% zh-CN UI (no language switcher) and supports S2 LocalDirectoryBar for unauthenticated and authenticated states', async () => {
    const user = userEvent.setup();
    const storage = createMemoryPackStorage();
    const onRequestLogin = vi.fn();
    const onSaveLocalPacksDir = vi.fn<(dirPath: string) => Promise<void>>(async () => {});

    const { rerender } = render(
      <AssetManagerPage
        games={SAMPLE_GAMES}
        initialGameId="reference-duel"
        storage={storage}
        isAuthenticated={false}
        localPacksDir={null}
        onSaveLocalPacksDir={onSaveLocalPacksDir}
        onRequestLogin={onRequestLogin}
      />,
    );

    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('同源资源包管理器');
    expect(screen.getByTestId('am-activate-btn')).toHaveTextContent('保存并激活资源包');
    expect(screen.getByTestId('am-export-tgp')).toHaveTextContent('导出 .tgp 资源包');
    expect(screen.queryByRole('button', { name: /English|中文切换|Language/i })).toBeNull();

    // Unauthenticated state: shows login prompt + button, hides dir input
    expect(screen.getByTestId('am-local-dir-status')).toHaveTextContent(
      '请先登录账号以配置本地资源目录',
    );
    expect(screen.queryByTestId('am-local-dir-input')).toBeNull();
    await user.click(screen.getByTestId('am-request-login-btn'));
    expect(onRequestLogin).toHaveBeenCalledTimes(1);

    // Authenticated without dir: shows unset status + input & save button
    rerender(
      <AssetManagerPage
        games={SAMPLE_GAMES}
        initialGameId="reference-duel"
        storage={storage}
        isAuthenticated={true}
        localPacksDir={null}
        onSaveLocalPacksDir={onSaveLocalPacksDir}
        onRequestLogin={onRequestLogin}
      />,
    );
    expect(screen.getByTestId('am-local-dir-status')).toHaveTextContent('未配置本地资源目录');

    await user.type(screen.getByTestId('am-local-dir-input'), '  /tmp/factory-packs  ');
    await user.click(screen.getByTestId('am-local-dir-save'));
    await waitFor(() => {
      expect(onSaveLocalPacksDir).toHaveBeenCalledWith('/tmp/factory-packs');
      expect(screen.getByTestId('am-local-dir-input')).toHaveValue('/tmp/factory-packs');
    });

    // Save error surfaces cleanly in am-error-banner
    onSaveLocalPacksDir.mockRejectedValueOnce(new Error('本地目录不可写'));
    await user.type(screen.getByTestId('am-local-dir-input'), '/unsaved');
    await user.click(screen.getByTestId('am-local-dir-save'));
    await waitFor(() => {
      expect(screen.getByTestId('am-error-banner')).toHaveTextContent('本地目录不可写');
    });

    // Signing out clears unsaved draft input so signing back in starts clean
    rerender(
      <AssetManagerPage
        games={SAMPLE_GAMES}
        initialGameId="reference-duel"
        storage={storage}
        isAuthenticated={false}
        localPacksDir={null}
        onSaveLocalPacksDir={onSaveLocalPacksDir}
        onRequestLogin={onRequestLogin}
      />,
    );
    rerender(
      <AssetManagerPage
        games={SAMPLE_GAMES}
        initialGameId="reference-duel"
        storage={storage}
        isAuthenticated={true}
        localPacksDir={null}
        onSaveLocalPacksDir={onSaveLocalPacksDir}
      />,
    );
    expect(screen.getByTestId('am-local-dir-input')).toHaveValue('');

    // Configured localPacksDir displays in am-local-dir-status
    rerender(
      <AssetManagerPage
        games={SAMPLE_GAMES}
        initialGameId="reference-duel"
        storage={storage}
        isAuthenticated={true}
        localPacksDir="/Users/demo/tabletop-packs"
        onSaveLocalPacksDir={onSaveLocalPacksDir}
      />,
    );
    expect(screen.getByTestId('am-local-dir-status')).toHaveTextContent('/Users/demo/tabletop-packs');

    expect(Object.keys(ASSET_TYPE_LABELS).sort()).toEqual([...ASSET_TYPES].sort());
    for (const label of Object.values(ASSET_TYPE_LABELS)) {
      expect(label).toMatch(/[\u4e00-\u9fff]/);
    }
  });

  it('preserves 100% raw bytes for model-3d, material-texture, and hdri-env slots without Canvas cropping and renders model3dMeta', async () => {
    const user = userEvent.setup();
    const storage = createMemoryPackStorage();

    const mixed3dSlots: GameSlotsManifest = validateSlotsManifest({
      gameId: 'tabletop-3d',
      schemaVersion: 1,
      defaultStrings: {
        CARD_01: '卡牌 01',
        MODEL_HERO: '英雄棋子',
        TEX_WOOD: '木纹贴图',
        ENV_STUDIO: '演播室光照',
      },
      slots: [
        {
          slotId: 'CARD_01',
          assetType: 'card',
          aspectRatio: 0.714,
          allowedRenderModes: ['artwork-only', 'full-card'],
          placeholder: { label: '卡牌 01', colorGroup: 'crimson', symbol: 'C1' },
        },
        {
          slotId: 'MODEL_HERO',
          assetType: 'model-3d',
          aspectRatio: 1,
          allowedRenderModes: ['artwork-only'],
          placeholder: { label: '英雄棋子', colorGroup: 'sky', symbol: '3D' },
          model3dMeta: {
            boundsCm: [3.2, 3.2, 5.5],
            upAxis: 'Y',
            pivot: 'bottom-center',
            allowedFormats: ['glb', 'gltf'],
            maxTriangles: 15000,
          },
        },
        {
          slotId: 'TEX_WOOD',
          assetType: 'material-texture',
          aspectRatio: 1,
          allowedRenderModes: ['artwork-only'],
          placeholder: { label: '木纹贴图', colorGroup: 'amber', symbol: 'TX' },
        },
        {
          slotId: 'ENV_STUDIO',
          assetType: 'hdri-env',
          aspectRatio: 2,
          allowedRenderModes: ['artwork-only'],
          placeholder: { label: '演播室光照', colorGroup: 'indigo', symbol: 'ENV' },
        },
      ],
    });

    const games3d: AssetManagerGameEntry[] = [
      {
        gameId: mixed3dSlots.gameId,
        title: '立体桌游',
        slots: mixed3dSlots,
        mountSlotPreview: mountSimpleTextSlotPreview,
      },
    ];

    expect(ASSET_TYPES).toHaveLength(13);
    const getContextSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext');

    render(
      <AssetManagerPage
        games={games3d}
        initialGameId="tabletop-3d"
        storage={storage}
      />,
    );

    expect(screen.getByTestId('am-slot-group-model-3d')).toHaveTextContent('3D 模型');
    expect(screen.getByTestId('am-slot-group-material-texture')).toHaveTextContent('材质贴图');
    expect(screen.getByTestId('am-slot-group-hdri-env')).toHaveTextContent('环境光照');

    // Select model-3d slot -> hides 2D crop editor, renders upload + model3dMeta
    await user.click(screen.getByTestId('am-slot-item-MODEL_HERO'));
    expect(screen.queryByTestId('am-crop-editor')).toBeNull();
    const modelUpload = screen.getByTestId('am-model3d-upload') as HTMLInputElement;
    expect(modelUpload).toHaveAttribute('accept', '.glb,.gltf');
    const metaBox = screen.getByTestId('am-model3d-meta');
    expect(metaBox).toHaveTextContent('3.2');
    expect(metaBox).toHaveTextContent('5.5');
    expect(metaBox).toHaveTextContent('Y');
    expect(metaBox).toHaveTextContent(/bottom-center/);
    expect(metaBox).toHaveTextContent(/glb/);
    expect(metaBox).toHaveTextContent(/gltf/);
    expect(metaBox).toHaveTextContent('15000');

    // Invalid format uploaded to model-3d slot -> rejected cleanly in am-error-banner
    const unvalidatedUser = userEvent.setup({ applyAccept: false });
    await unvalidatedUser.upload(modelUpload, createTinyPngFile('MODEL_HERO.png'));
    await waitFor(() => {
      expect(screen.getByTestId('am-error-banner')).toHaveTextContent(/MODEL_HERO/);
    });

    const rawGlbBytes = buildValidGlbWithPayload(new Uint8Array([0xde, 0xad, 0xbe, 0xef, 42, 99, 7, 13]));
    const glbFile = new File([rawGlbBytes.slice()], 'MODEL_HERO.glb', { type: '' });
    await user.upload(modelUpload, glbFile);
    await waitFor(() => {
      expect(screen.queryByTestId('am-error-banner')).toBeNull();
      expect(screen.getByTestId('am-model3d-panel')).toHaveTextContent('model/gltf-binary');
      expect(screen.getByTestId('am-model3d-panel')).toHaveTextContent(`${rawGlbBytes.byteLength}`);
    });

    // Select material-texture slot -> hides 2D crop editor, raw PNG bytes preserved
    await user.click(screen.getByTestId('am-slot-item-TEX_WOOD'));
    expect(screen.queryByTestId('am-crop-editor')).toBeNull();
    const texUpload = screen.getByTestId('am-model3d-upload') as HTMLInputElement;
    expect(texUpload).toHaveAttribute('accept', '.png,.webp');
    const rawTexBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4, 5, 6, 7, 8]);
    await user.upload(texUpload, new File([rawTexBytes.slice()], 'TEX_WOOD.png', { type: 'image/png' }));
    await waitFor(() => {
      expect(screen.getByTestId('am-model3d-panel')).toHaveTextContent('image/png');
    });

    // Select hdri-env slot -> hides 2D crop editor, raw .hdr bytes preserved
    await user.click(screen.getByTestId('am-slot-item-ENV_STUDIO'));
    expect(screen.queryByTestId('am-crop-editor')).toBeNull();
    const envUpload = screen.getByTestId('am-model3d-upload') as HTMLInputElement;
    expect(envUpload).toHaveAttribute('accept', '.hdr,.exr,.png,.webp');
    const rawHdrBytes = textEncoder.encode('#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 1 +X 1\nABCD');
    await user.upload(envUpload, new File([rawHdrBytes.slice()], 'ENV_STUDIO.hdr', { type: '' }));
    await waitFor(() => {
      expect(screen.getByTestId('am-model3d-panel')).toHaveTextContent('image/vnd.radiance');
    });

    // Canvas 2D getContext must NEVER have been touched for non-2D slots
    expect(getContextSpy).not.toHaveBeenCalled();

    // Activate & Export .tgp, then decompress exported archive and verify exact byte-for-byte equality
    let exportedBytes: Uint8Array | null = null;
    const originalCreate = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
    const originalRevoke = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
    Object.defineProperty(URL, 'createObjectURL', {
      value: vi.fn((blob: Blob) => {
        if (blob.type === 'application/zip') {
          const reader = new FileReader();
          reader.onload = () => {
            exportedBytes = new Uint8Array(reader.result as ArrayBuffer);
          };
          reader.readAsArrayBuffer(blob);
        }
        return 'blob:export-3d';
      }),
      configurable: true,
    });
    const revokeMock = vi.fn();
    Object.defineProperty(URL, 'revokeObjectURL', { value: revokeMock, configurable: true });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    try {
      await user.click(screen.getByTestId('am-activate-btn'));
      await waitFor(async () => {
        const active = await storage.getActivePack('tabletop-3d');
        expect(active).not.toBeNull();
        expect(active?.manifest.slotMappings.MODEL_HERO?.path).toBe('models/MODEL_HERO.glb');
        expect(active?.manifest.slotMappings.TEX_WOOD?.path).toBe('textures/TEX_WOOD.png');
        expect(active?.manifest.slotMappings.ENV_STUDIO?.path).toBe('env/ENV_STUDIO.hdr');
      });

      await user.click(screen.getByTestId('am-export-tgp'));
      await waitFor(() => expect(exportedBytes).not.toBeNull());

      const verified = await decodeAndVerifyTgpPack(exportedBytes!, 'tabletop-3d', 1);
      expect(verified.manifest.slotMappings.MODEL_HERO?.path).toBe('models/MODEL_HERO.glb');
      expect(verified.manifest.slotMappings.TEX_WOOD?.path).toBe('textures/TEX_WOOD.png');
      expect(verified.manifest.slotMappings.ENV_STUDIO?.path).toBe('env/ENV_STUDIO.hdr');
      expect(verified.images.MODEL_HERO?.mimeType).toBe('model/gltf-binary');
      expect(verified.images.TEX_WOOD?.mimeType).toBe('image/png');
      expect(verified.images.ENV_STUDIO?.mimeType).toBe('image/vnd.radiance');
      expect(verified.images.MODEL_HERO?.cropMeta).toBeUndefined();
      expect(verified.images.TEX_WOOD?.cropMeta).toBeUndefined();
      expect(verified.images.ENV_STUDIO?.cropMeta).toBeUndefined();
      expect(Array.from(verified.images.MODEL_HERO?.bytes ?? [])).toEqual(Array.from(rawGlbBytes));
      expect(Array.from(verified.images.TEX_WOOD?.bytes ?? [])).toEqual(Array.from(rawTexBytes));
      expect(Array.from(verified.images.ENV_STUDIO?.bytes ?? [])).toEqual(Array.from(rawHdrBytes));

      // Batch upload also matches .glb / .webp / .exr by stem case-insensitively with raw bytes preserved
      const batchGlbBytes = buildValidGlbWithPayload(new Uint8Array([9, 8, 7, 6, 5, 4, 3, 2]));
      const batchExrBytes = new Uint8Array([0x76, 0x2f, 0x31, 0x01, 2, 0, 0, 0]);
      const batchWebpBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 12, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
      await user.upload(screen.getByTestId('am-batch-upload'), [
        new File([batchGlbBytes.slice()], 'model_hero.glb', { type: '' }),
        new File([batchWebpBytes.slice()], 'tex_wood.webp', { type: '' }),
        new File([batchExrBytes.slice()], 'env_studio.exr', { type: '' }),
      ]);
      await waitFor(() => {
        expect(screen.getByTestId('am-slot-group-hdri-env')).toHaveTextContent(/1\s*\/\s*1/);
      });
      expect(getContextSpy).not.toHaveBeenCalled();

      exportedBytes = null;
      await user.click(screen.getByTestId('am-export-tgp'));
      await waitFor(() => {
        expect(exportedBytes).not.toBeNull();
        expect(revokeMock).toHaveBeenCalledWith('blob:export-3d');
      });
      const batchVerified = await decodeAndVerifyTgpPack(exportedBytes!, 'tabletop-3d', 1);
      expect(batchVerified.manifest.slotMappings.MODEL_HERO?.path).toBe('models/MODEL_HERO.glb');
      expect(batchVerified.manifest.slotMappings.TEX_WOOD?.path).toBe('textures/TEX_WOOD.webp');
      expect(batchVerified.manifest.slotMappings.ENV_STUDIO?.path).toBe('env/ENV_STUDIO.exr');
      expect(Array.from(batchVerified.images.MODEL_HERO?.bytes ?? [])).toEqual(
        Array.from(batchGlbBytes),
      );
      expect(Array.from(batchVerified.images.TEX_WOOD?.bytes ?? [])).toEqual(
        Array.from(batchWebpBytes),
      );
      expect(Array.from(batchVerified.images.ENV_STUDIO?.bytes ?? [])).toEqual(
        Array.from(batchExrBytes),
      );
    } finally {
      if (originalCreate) Object.defineProperty(URL, 'createObjectURL', originalCreate);
      else Reflect.deleteProperty(URL, 'createObjectURL');
      if (originalRevoke) Object.defineProperty(URL, 'revokeObjectURL', originalRevoke);
      else Reflect.deleteProperty(URL, 'revokeObjectURL');
    }
  });

  it('updates mounted mountSlotPreview in place via handle.update without remounting and isolates adapters under React.StrictMode', async () => {
    const user = userEvent.setup();
    const storage = createMemoryPackStorage();

    const refStats = {
      mounts: [] as HTMLElement[],
      updates: [] as string[],
      unmounts: 0,
    };
    const secondStats = {
      mounts: [] as HTMLElement[],
      updates: [] as string[],
      unmounts: 0,
    };

    const trackedGames: AssetManagerGameEntry[] = [
      {
        gameId: REFERENCE_DUEL_SLOTS.gameId,
        title: '参考对决',
        slots: REFERENCE_DUEL_SLOTS,
        mountSlotPreview: (container, ctx) => {
          refStats.mounts.push(container);
          const inner = mountReferenceDuelSlotPreview(container, ctx);
          return {
            update(nextCtx) {
              refStats.updates.push(nextCtx.slotId);
              inner.update(nextCtx);
            },
            unmount() {
              refStats.unmounts += 1;
              inner.unmount();
            },
          };
        },
      },
      {
        gameId: SECOND_GAME_SLOTS.gameId,
        title: '棋盘遭遇战',
        slots: SECOND_GAME_SLOTS,
        mountSlotPreview: (container, ctx) => {
          secondStats.mounts.push(container);
          const inner = mountSimpleTextSlotPreview(container, ctx);
          return {
            update(nextCtx) {
              secondStats.updates.push(nextCtx.slotId);
              inner.update(nextCtx);
            },
            unmount() {
              secondStats.unmounts += 1;
              inner.unmount();
            },
          };
        },
      },
    ];

    render(
      <React.StrictMode>
        <AssetManagerPage
          games={trackedGames}
          initialGameId="reference-duel"
          storage={storage}
        />
      </React.StrictMode>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('am-preview-placeholder')).toHaveTextContent('卡牌 01');
    });

    const mountsAfterInit = refStats.mounts.length;
    const unmountsAfterInit = refStats.unmounts;
    expect(refStats.updates).toHaveLength(0);
    // StrictMode mounts 2 panes (each mounted->unmounted->remounted = 4 calls, 2 unmounts)
    expect(mountsAfterInit).toBe(4);
    expect(unmountsAfterInit).toBe(2);

    // Switching slot calls handle.update(...) on both panes WITHOUT remounting or unmounting
    await user.click(screen.getByTestId('am-slot-item-CARD_02'));
    await waitFor(() => {
      expect(screen.getByTestId('am-preview-placeholder')).toHaveTextContent('卡牌 02');
    });
    expect(refStats.mounts.length).toBe(mountsAfterInit);
    expect(refStats.unmounts).toBe(unmountsAfterInit);
    expect(refStats.updates).toEqual(['CARD_02', 'CARD_02']);

    // Editing string override updates packed pane via handle.update(...) WITHOUT remounting
    const updatesBeforeType = refStats.updates.length;
    const card2Input = screen.getByTestId('am-string-input-CARD_02');
    await user.clear(card2Input);
    await user.type(card2Input, '铁壁护盾');
    await waitFor(() => {
      expect(screen.getByTestId('am-preview-packed')).toHaveTextContent('铁壁护盾');
    });
    expect(refStats.mounts.length).toBe(mountsAfterInit);
    expect(refStats.unmounts).toBe(unmountsAfterInit);
    expect(refStats.updates.length).toBeGreaterThan(updatesBeforeType);

    // Switching game unmounts previous adapter and mounts new adapter on fresh distinct child elements
    await user.selectOptions(screen.getByTestId('am-game-select'), 'grid-skirmish');
    await waitFor(() => {
      expect(screen.getByTestId('am-preview-placeholder')).toHaveTextContent('Player Mat');
    });
    expect(refStats.unmounts).toBe(4);
    expect(secondStats.mounts.length).toBeGreaterThanOrEqual(2);
    for (const secondEl of secondStats.mounts) {
      expect(refStats.mounts).not.toContain(secondEl);
    }
  });

  it('validates .gltf/.glb content, enforces allowedFormats and slot path compatibility on upload/import, and preserves bytes across active pack reload + re-export', async () => {
    const user = userEvent.setup();
    const unvalidatedUser = userEvent.setup({ applyAccept: false });
    const storage = createMemoryPackStorage();

    const strict3dSlots: GameSlotsManifest = validateSlotsManifest({
      gameId: 'strict-3d-game',
      schemaVersion: 1,
      defaultStrings: {
        MODEL_FLEX: '通用模型',
        MODEL_GLB_ONLY: '仅GLB模型',
        TEX_SURFACE: '表面贴图',
        ENV_LIGHT: '环境光贴图',
      },
      slots: [
        {
          slotId: 'MODEL_FLEX',
          assetType: 'model-3d',
          aspectRatio: 1,
          allowedRenderModes: ['artwork-only'],
          placeholder: { label: '通用模型', colorGroup: 'sky', symbol: 'MF' },
          model3dMeta: {
            boundsCm: [2.5, 2.5, 4.0],
            upAxis: 'Z',
            pivot: 'center',
            allowedFormats: ['glb', 'gltf'],
            maxTriangles: 8000,
          },
        },
        {
          slotId: 'MODEL_GLB_ONLY',
          assetType: 'model-3d',
          aspectRatio: 1,
          allowedRenderModes: ['artwork-only'],
          placeholder: { label: '仅GLB模型', colorGroup: 'amber', symbol: 'MG' },
          model3dMeta: {
            boundsCm: [1.5, 1.5, 3.0],
            upAxis: 'Y',
            pivot: 'bottom-center',
            allowedFormats: ['glb'],
          },
        },
        {
          slotId: 'TEX_SURFACE',
          assetType: 'material-texture',
          aspectRatio: 1,
          allowedRenderModes: ['artwork-only'],
          placeholder: { label: '表面贴图', colorGroup: 'emerald', symbol: 'TX' },
        },
        {
          slotId: 'ENV_LIGHT',
          assetType: 'hdri-env',
          aspectRatio: 2,
          allowedRenderModes: ['artwork-only'],
          placeholder: { label: '环境光贴图', colorGroup: 'indigo', symbol: 'EV' },
        },
      ],
    });

    const strictGames: AssetManagerGameEntry[] = [
      {
        gameId: strict3dSlots.gameId,
        title: '严格3D检验',
        slots: strict3dSlots,
        mountSlotPreview: mountSimpleTextSlotPreview,
      },
    ];

    const validGlbBytes = buildValidGlbWithPayload(new Uint8Array([11, 22, 33, 44]));
    const embeddedGltfBytes = textEncoder.encode(
      JSON.stringify({
        asset: { version: '2.0' },
        buffers: [{ uri: 'data:application/octet-stream;base64,AAAA', byteLength: 3 }],
        images: [{ uri: 'data:image/png;base64,AAAA' }],
      }),
    );
    const externalUriGltfBytes = textEncoder.encode(
      JSON.stringify({
        asset: { version: '2.0' },
        buffers: [{ uri: 'mesh.bin', byteLength: 16 }],
      }),
    );
    const corruptGlbBytes = new Uint8Array([0x00, 0x01, 0x02, 0x03, 0x04]);
    const rawTexBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 7, 8, 9, 10]);
    const rawEnvBytes = textEncoder.encode('#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 1 +X 1\nXYZ!');

    render(
      <AssetManagerPage
        games={strictGames}
        initialGameId="strict-3d-game"
        storage={storage}
      />,
    );

    // 1. MODEL_FLEX rejects external-URI .gltf and corrupted .glb immediately on upload
    const flexUpload = screen.getByTestId('am-model3d-upload') as HTMLInputElement;
    expect(flexUpload).toHaveAttribute('accept', '.glb,.gltf');

    await user.upload(flexUpload, new File([externalUriGltfBytes], 'MODEL_FLEX.gltf', { type: '' }));
    await waitFor(() => {
      expect(screen.getByTestId('am-error-banner')).toHaveTextContent(
        /MODEL_FLEX\.gltf.*external URI/i,
      );
    });
    expect(screen.getByTestId('am-slot-group-model-3d')).toHaveTextContent(/0\s*\/\s*2/);

    await user.upload(flexUpload, new File([corruptGlbBytes], 'MODEL_FLEX.glb', { type: '' }));
    await waitFor(() => {
      expect(screen.getByTestId('am-error-banner')).toHaveTextContent(
        /MODEL_FLEX\.glb.*truncated/i,
      );
    });
    expect(screen.getByTestId('am-slot-group-model-3d')).toHaveTextContent(/0\s*\/\s*2/);

    // Self-contained .gltf upload succeeds and clears error
    await user.upload(flexUpload, new File([embeddedGltfBytes], 'MODEL_FLEX.gltf', { type: '' }));
    await waitFor(() => {
      expect(screen.queryByTestId('am-error-banner')).toBeNull();
      expect(screen.getByTestId('am-model3d-panel')).toHaveTextContent('model/gltf+json');
      expect(screen.getByTestId('am-model3d-panel')).toHaveTextContent(
        `${embeddedGltfBytes.byteLength}`,
      );
    });

    // 2. MODEL_GLB_ONLY derives accept=".glb" and rejects .gltf on upload
    await user.click(screen.getByTestId('am-slot-item-MODEL_GLB_ONLY'));
    const glbOnlyUpload = screen.getByTestId('am-model3d-upload') as HTMLInputElement;
    expect(glbOnlyUpload).toHaveAttribute('accept', '.glb');

    await unvalidatedUser.upload(
      glbOnlyUpload,
      new File([embeddedGltfBytes], 'MODEL_GLB_ONLY.gltf', { type: '' }),
    );
    await waitFor(() => {
      expect(screen.getByTestId('am-error-banner')).toHaveTextContent(/MODEL_GLB_ONLY/);
    });
    expect(screen.getByTestId('am-slot-group-model-3d')).toHaveTextContent(/1\s*\/\s*2/);

    await user.upload(glbOnlyUpload, new File([validGlbBytes], 'MODEL_GLB_ONLY.glb', { type: '' }));
    await waitFor(() => {
      expect(screen.queryByTestId('am-error-banner')).toBeNull();
      expect(screen.getByTestId('am-model3d-panel')).toHaveTextContent('model/gltf-binary');
    });

    // Bind TEX_SURFACE + ENV_LIGHT, activate, and export round-trip
    await user.click(screen.getByTestId('am-slot-item-TEX_SURFACE'));
    await user.upload(
      screen.getByTestId('am-model3d-upload'),
      new File([rawTexBytes], 'TEX_SURFACE.png', { type: 'image/png' }),
    );
    await user.click(screen.getByTestId('am-slot-item-ENV_LIGHT'));
    await user.upload(
      screen.getByTestId('am-model3d-upload'),
      new File([rawEnvBytes], 'ENV_LIGHT.hdr', { type: '' }),
    );

    await user.click(screen.getByTestId('am-activate-btn'));
    await waitFor(async () => {
      const active = await storage.getActivePack('strict-3d-game');
      expect(active?.manifest.slotMappings.MODEL_FLEX?.path).toBe('models/MODEL_FLEX.gltf');
      expect(active?.manifest.slotMappings.MODEL_GLB_ONLY?.path).toBe('models/MODEL_GLB_ONLY.glb');
    });

    // 3. Reject invalid .tgp imports without touching active pack:
    // (a) .gltf mapped to allowedFormats: ['glb'] slot
    const gltfForGlbOnlyPack = encodeTgpPack(
      await createTgpPackData({
        packId: 'bad-gltf-for-glb-only',
        gameId: 'strict-3d-game',
        schemaVersion: 1,
        name: 'Bad Format Pack',
        version: '1.0.0',
        defaultRenderMode: 'artwork-only',
        entries: [
          {
            slotId: 'MODEL_GLB_ONLY',
            path: 'models/MODEL_GLB_ONLY.gltf',
            mimeType: 'model/gltf+json',
            bytes: embeddedGltfBytes,
          },
        ],
      }),
    );
    await unvalidatedUser.upload(
      screen.getByTestId('am-import-tgp'),
      createArchiveFile('bad-format.tgp', gltfForGlbOnlyPack),
    );
    await waitFor(() => {
      expect(screen.getByTestId('am-error-banner')).toHaveTextContent(
        /MODEL_GLB_ONLY.*仅支持.*glb/,
      );
    });
    expect((await storage.getActivePack('strict-3d-game'))?.images.MODEL_FLEX?.mimeType).toBe(
      'model/gltf+json',
    );

    // (b) 2D image path images/MODEL_GLB_ONLY.png mapped to model-3d slot
    const pngMappedTo3dPack = encodeTgpPack(
      await createTgpPackData({
        packId: 'bad-2d-in-3d',
        gameId: 'strict-3d-game',
        schemaVersion: 1,
        name: 'Bad 2D In 3D',
        version: '1.0.0',
        defaultRenderMode: 'artwork-only',
        entries: [
          {
            slotId: 'MODEL_GLB_ONLY',
            path: 'images/MODEL_GLB_ONLY.png',
            mimeType: 'image/png',
            bytes: rawTexBytes,
          },
        ],
      }),
    );
    await unvalidatedUser.upload(
      screen.getByTestId('am-import-tgp'),
      createArchiveFile('bad-2d-in-3d.tgp', pngMappedTo3dPack),
    );
    await waitFor(() => {
      expect(screen.getByTestId('am-error-banner')).toHaveTextContent(
        /不兼容.*images\/MODEL_GLB_ONLY\.png/,
      );
    });
    expect((await storage.getActivePack('strict-3d-game'))?.images.MODEL_GLB_ONLY?.mimeType).toBe(
      'model/gltf-binary',
    );

    // 4. Reload active pack in fresh AssetManagerPage mount -> verify Model3dSlotPanel & re-export byte parity
    cleanup();
    let reExportedBytes: Uint8Array | null = null;
    const originalCreate = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
    const originalRevoke = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
    const revokeMock = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', {
      value: vi.fn((blob: Blob) => {
        if (blob.type === 'application/zip') {
          const reader = new FileReader();
          reader.onload = () => {
            reExportedBytes = new Uint8Array(reader.result as ArrayBuffer);
          };
          reader.readAsArrayBuffer(blob);
        }
        return 'blob:reexport-3d';
      }),
      configurable: true,
    });
    Object.defineProperty(URL, 'revokeObjectURL', { value: revokeMock, configurable: true });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    try {
      render(
        <AssetManagerPage
          games={strictGames}
          initialGameId="strict-3d-game"
          storage={storage}
        />,
      );

      await waitFor(() => {
        expect(screen.getByTestId('am-model3d-panel')).toHaveTextContent('model/gltf+json');
        expect(screen.getByTestId('am-model3d-panel')).toHaveTextContent(
          `${embeddedGltfBytes.byteLength}`,
        );
      });
      expect(screen.getByTestId('am-model3d-meta')).toHaveTextContent('8000');
      expect(screen.getByTestId('am-model3d-meta')).toHaveTextContent(/center/);

      await user.click(screen.getByTestId('am-slot-item-TEX_SURFACE'));
      expect(screen.getByTestId('am-model3d-panel')).toHaveTextContent('image/png');
      expect(screen.getByTestId('am-model3d-panel')).toHaveTextContent(`${rawTexBytes.byteLength}`);

      await user.click(screen.getByTestId('am-slot-item-ENV_LIGHT'));
      expect(screen.getByTestId('am-model3d-panel')).toHaveTextContent('image/vnd.radiance');
      expect(screen.getByTestId('am-model3d-panel')).toHaveTextContent(`${rawEnvBytes.byteLength}`);

      await user.click(screen.getByTestId('am-export-tgp'));
      await waitFor(() => {
        expect(reExportedBytes).not.toBeNull();
        expect(revokeMock).toHaveBeenCalledWith('blob:reexport-3d');
      });

      const reVerified = await decodeAndVerifyTgpPack(reExportedBytes!, 'strict-3d-game', 1);
      expect(reVerified.images.MODEL_FLEX?.mimeType).toBe('model/gltf+json');
      expect(Array.from(reVerified.images.MODEL_FLEX?.bytes ?? [])).toEqual(
        Array.from(embeddedGltfBytes),
      );
      expect(reVerified.images.MODEL_GLB_ONLY?.mimeType).toBe('model/gltf-binary');
      expect(Array.from(reVerified.images.MODEL_GLB_ONLY?.bytes ?? [])).toEqual(
        Array.from(validGlbBytes),
      );
      expect(reVerified.images.TEX_SURFACE?.mimeType).toBe('image/png');
      expect(Array.from(reVerified.images.TEX_SURFACE?.bytes ?? [])).toEqual(
        Array.from(rawTexBytes),
      );
      expect(reVerified.images.ENV_LIGHT?.mimeType).toBe('image/vnd.radiance');
      expect(Array.from(reVerified.images.ENV_LIGHT?.bytes ?? [])).toEqual(
        Array.from(rawEnvBytes),
      );
      expect(reVerified.images.MODEL_FLEX?.cropMeta).toBeUndefined();
      expect(reVerified.images.TEX_SURFACE?.cropMeta).toBeUndefined();
      expect(reVerified.images.ENV_LIGHT?.cropMeta).toBeUndefined();
    } finally {
      if (originalCreate) Object.defineProperty(URL, 'createObjectURL', originalCreate);
      else Reflect.deleteProperty(URL, 'createObjectURL');
      if (originalRevoke) Object.defineProperty(URL, 'revokeObjectURL', originalRevoke);
      else Reflect.deleteProperty(URL, 'revokeObjectURL');
    }
  });

  it('skips initial S2 storage fetch when unauthenticated or localPacksDir is unset and translates LocalApiStorageError codes to zh-CN', async () => {
    const user = userEvent.setup();
    const mocks = await generateMockPacks(REFERENCE_DUEL_SLOTS);
    const listPacks = vi
      .fn()
      .mockRejectedValue(new LocalApiStorageError(401, 'UNAUTHORIZED', 'Authentication required'));
    const getActivePack = vi
      .fn()
      .mockRejectedValue(new LocalApiStorageError(400, 'LOCAL_DIR_NOT_SET', 'Local dir not set'));
    const importPack = vi
      .fn()
      .mockRejectedValue(new LocalApiStorageError(401, 'UNAUTHORIZED', 'Authentication required'));
    const setActivePack = vi
      .fn()
      .mockRejectedValue(new LocalApiStorageError(403, 'LOOPBACK_ONLY', 'Loopback only'));
    const deletePack = vi.fn();

    const s2Storage = {
      importPack,
      listPacks,
      getActivePack,
      getActivePackId: vi.fn().mockResolvedValue(null),
      setActivePack,
      deletePack,
    };

    const onSaveLocalPacksDir = vi.fn<(dirPath: string) => Promise<void>>(async () => {});

    // 1. Unauthenticated mount: skips initial listPacks/getActivePack and shows zero error banner
    const { rerender } = render(
      <AssetManagerPage
        games={SAMPLE_GAMES}
        initialGameId="reference-duel"
        storage={s2Storage}
        isAuthenticated={false}
        localPacksDir={null}
        onSaveLocalPacksDir={onSaveLocalPacksDir}
      />,
    );

    expect(listPacks).not.toHaveBeenCalled();
    expect(getActivePack).not.toHaveBeenCalled();
    expect(screen.queryByTestId('am-error-banner')).toBeNull();

    // 2. Authenticated without localPacksDir: still skips initial fetch and keeps zero error banner
    rerender(
      <AssetManagerPage
        games={SAMPLE_GAMES}
        initialGameId="reference-duel"
        storage={s2Storage}
        isAuthenticated={true}
        localPacksDir={null}
        onSaveLocalPacksDir={onSaveLocalPacksDir}
      />,
    );

    expect(listPacks).not.toHaveBeenCalled();
    expect(getActivePack).not.toHaveBeenCalled();
    expect(screen.queryByTestId('am-error-banner')).toBeNull();

    // 3. User-triggered storage actions map each LocalApiStorageError code to Simplified Chinese
    const expectedCases: Array<{
      error: LocalApiStorageError;
      expectedText: string;
      forbiddenRaw: string;
    }> = [
      {
        error: new LocalApiStorageError(401, 'UNAUTHORIZED', 'Authentication required'),
        expectedText: '请先登录账号后再管理本地资源包',
        forbiddenRaw: 'UNAUTHORIZED (401)',
      },
      {
        error: new LocalApiStorageError(400, 'LOCAL_DIR_NOT_SET', 'Local dir not set'),
        expectedText: '尚未配置本地资源目录',
        forbiddenRaw: 'LOCAL_DIR_NOT_SET (400)',
      },
      {
        error: new LocalApiStorageError(403, 'LOOPBACK_ONLY', 'Loopback only'),
        expectedText: '仅限本机回环连接',
        forbiddenRaw: 'LOOPBACK_ONLY (403)',
      },
      {
        error: new LocalApiStorageError(403, 'FORBIDDEN_ORIGIN', 'Cross-origin rejected'),
        expectedText: '同源安全校验未通过',
        forbiddenRaw: 'FORBIDDEN_ORIGIN (403)',
      },
      {
        error: new LocalApiStorageError(400, 'LOCAL_DIR_NOT_ACCESSIBLE', 'Dir missing'),
        expectedText: '配置的本地资源目录不可访问',
        forbiddenRaw: 'LOCAL_DIR_NOT_ACCESSIBLE (400)',
      },
      {
        error: new LocalApiStorageError(400, 'INVALID_PACK_ID', 'Reserved packId'),
        expectedText: '资源包标识无效或使用了保留名称',
        forbiddenRaw: 'INVALID_PACK_ID (400)',
      },
    ];

    for (const item of expectedCases) {
      importPack.mockRejectedValueOnce(item.error);
      await user.upload(
        screen.getByTestId('am-import-tgp'),
        createArchiveFile('sample.tgp', mocks.artworkOnly),
      );
      await waitFor(() => {
        const banner = screen.getByTestId('am-error-banner');
        expect(banner).toHaveTextContent(item.expectedText);
        expect(banner.textContent).not.toContain(item.forbiddenRaw);
      });
    }

    // 4. When localPacksDir IS configured and remote directory is inaccessible, initial fetch runs and displays Chinese error
    listPacks.mockRejectedValueOnce(
      new LocalApiStorageError(400, 'LOCAL_DIR_NOT_ACCESSIBLE', 'Dir missing on disk'),
    );
    getActivePack.mockResolvedValueOnce(null);
    rerender(
      <AssetManagerPage
        games={SAMPLE_GAMES}
        initialGameId="reference-duel"
        storage={s2Storage}
        isAuthenticated={true}
        localPacksDir="/tmp/missing-packs-dir"
        onSaveLocalPacksDir={onSaveLocalPacksDir}
      />,
    );

    await waitFor(() => {
      expect(listPacks).toHaveBeenCalledWith('reference-duel');
      expect(screen.getByTestId('am-error-banner')).toHaveTextContent(
        '配置的本地资源目录不可访问',
      );
    });
  });

  it('applies explicit non-empty inline borders/backgrounds on all controls (Tailwind Preflight immunity) and never renders empty-src <img> in CropAlignEditor', async () => {
    const user = userEvent.setup();
    const storage = createMemoryPackStorage();
    const mocks = await generateMockPacks(REFERENCE_DUEL_SLOTS);
    const onSaveLocalPacksDir = vi.fn<(dirPath: string) => Promise<void>>(async () => {});

    const assertExplicitControlStyles = (el: HTMLElement): void => {
      expect(el.style.backgroundColor).not.toBe('');
      expect(el.style.backgroundColor).not.toBe('transparent');
      expect(el.style.borderWidth).toBe('1px');
      expect(el.style.borderStyle).toBe('solid');
      expect(el.style.borderColor).not.toBe('');
      expect(el.style.borderRadius).not.toBe('');
      expect(el.style.padding).not.toBe('');
    };

    const { rerender } = render(
      <AssetManagerPage
        games={SAMPLE_GAMES}
        initialGameId="reference-duel"
        storage={storage}
        isAuthenticated={false}
        localPacksDir={null}
        onSaveLocalPacksDir={onSaveLocalPacksDir}
        onRequestLogin={vi.fn()}
      />,
    );

    assertExplicitControlStyles(screen.getByTestId('am-request-login-btn'));
    assertExplicitControlStyles(screen.getByTestId('am-game-select'));
    assertExplicitControlStyles(screen.getByTestId('am-pack-name-input'));
    assertExplicitControlStyles(screen.getByTestId('am-render-mode-select'));
    assertExplicitControlStyles(screen.getByTestId('am-activate-btn'));
    assertExplicitControlStyles(screen.getByTestId('am-export-tgp'));
    assertExplicitControlStyles(screen.getByTestId('am-import-tgp'));
    assertExplicitControlStyles(screen.getByTestId('am-slot-upload'));
    assertExplicitControlStyles(screen.getByTestId('am-batch-upload'));

    const disabledUninstall = screen.getByTestId('am-uninstall-btn');
    assertExplicitControlStyles(disabledUninstall);
    expect(disabledUninstall).toBeDisabled();
    expect(disabledUninstall.style.opacity).toBe('0.45');
    expect(disabledUninstall.style.cursor).toBe('not-allowed');

    // Unbound CropAlignEditor must not emit any <img src="">
    const cropEditor = screen.getByTestId('am-crop-editor');
    expect(cropEditor.querySelector('img')).toBeNull();

    // Authenticated with localPacksDir: verify am-local-dir-input / am-local-dir-save styles
    rerender(
      <AssetManagerPage
        games={SAMPLE_GAMES}
        initialGameId="reference-duel"
        storage={storage}
        isAuthenticated={true}
        localPacksDir="/tmp/styled-packs"
        onSaveLocalPacksDir={onSaveLocalPacksDir}
        onRequestLogin={vi.fn()}
      />,
    );

    assertExplicitControlStyles(screen.getByTestId('am-local-dir-input'));
    assertExplicitControlStyles(screen.getByTestId('am-local-dir-save'));

    // Import an active pack -> am-uninstall-btn becomes enabled & interactive
    await user.upload(
      screen.getByTestId('am-import-tgp'),
      createArchiveFile('styled.tgp', mocks.artworkOnly),
    );
    await waitFor(() => {
      expect(screen.getByTestId('am-uninstall-btn')).toBeEnabled();
    });
    expect(screen.getByTestId('am-uninstall-btn').style.cursor).toBe('pointer');
    expect(screen.getByTestId('am-uninstall-btn').style.opacity).not.toBe('0.45');

    // Verify no <img> anywhere inside AssetManagerPage has empty src=""
    for (const img of Array.from(document.querySelectorAll('img'))) {
      expect(img.getAttribute('src')).toBeTruthy();
    }

    // Even if URL.createObjectURL returns empty string, CropAlignEditor must omit <img> rather than rendering src=""
    cleanup();
    const originalCreateUrl = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
    Object.defineProperty(URL, 'createObjectURL', {
      value: vi.fn(() => ''),
      configurable: true,
    });
    try {
      const card1Slot = REFERENCE_DUEL_SLOTS.slots.find((s) => s.slotId === 'CARD_01')!;
      const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
      render(
        <CropAlignEditor
          slot={card1Slot}
          entry={{
            slotId: 'CARD_01',
            mimeType: 'image/png',
            bytes: pngBytes,
            sourceBytes: pngBytes,
            sourceMimeType: 'image/png',
            crop: { zoom: 1, offsetX: 0, offsetY: 0 },
          }}
          defaultRenderMode="artwork-only"
          strings={createStringResolver(REFERENCE_DUEL_SLOTS.defaultStrings)}
          onUploadSlotImage={vi.fn()}
          onChangeCrop={vi.fn()}
          onChangeSlotRenderMode={vi.fn()}
          onClearSlotImage={vi.fn()}
        />,
      );
      expect(screen.getByTestId('am-crop-editor').querySelector('img[src=""]')).toBeNull();
      expect(screen.getByTestId('am-crop-editor').querySelector('img')).toBeNull();
    } finally {
      if (originalCreateUrl) Object.defineProperty(URL, 'createObjectURL', originalCreateUrl);
      else Reflect.deleteProperty(URL, 'createObjectURL');
    }
  });

  it('decouples independent vertical scrolling for left slot list and right detail pane', () => {
    const storage = createMemoryPackStorage();
    render(
      <AssetManagerPage
        games={SAMPLE_GAMES}
        initialGameId="reference-duel"
        storage={storage}
      />,
    );

    const workspace = screen.getByTestId('am-split-workspace');
    const slotPane = screen.getByTestId('am-slot-list-pane');
    const slotScroll = screen.getByTestId('am-slot-list-scroll');
    const detailPane = screen.getByTestId('am-detail-pane');

    expect(workspace.style.overflow).toBe('hidden');
    expect(slotPane.style.overflow).toBe('hidden');
    expect(slotScroll.style.overflowY).toBe('auto');
    expect(detailPane.style.overflowY).toBe('auto');
    expect(slotScroll).not.toBe(detailPane);
  });
});
