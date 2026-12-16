import 'fake-indexeddb/auto';
import { createElement, isValidElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import {
  DefaultPlaceholderCard,
  DefaultPlaceholderDiceFace,
  DefaultPlaceholderIcon,
  DefaultPlaceholderToken,
  createAssetResolver,
  createIdbPackStorage,
  createMemoryPackStorage,
  createStringResolver,
  decodeAndVerifyTgpPack,
  encodeTgpPack,
  generateMockPacks,
  validateSlotsManifest,
  type GameSlotsManifest,
  type PackStorage,
} from '../src/index.js';

function createTestSlots(gameId = 'reference-duel'): GameSlotsManifest {
  return validateSlotsManifest({
    gameId,
    schemaVersion: 1,
    defaultStrings: {
      CARD_01: 'Card 01',
      CARD_02: 'Card 02',
      DIE_1_FACE_1: 'Die 1',
      ICON_ATK: 'Attack',
      TOKEN_HP: 'HP',
    },
    slots: [
      {
        slotId: 'CARD_01',
        assetType: 'card',
        aspectRatio: 0.714,
        allowedRenderModes: ['full-card', 'artwork-only'],
        placeholder: { label: 'Card 01', colorGroup: 'crimson', symbol: 'C1' },
      },
      {
        slotId: 'CARD_02',
        assetType: 'card',
        aspectRatio: 0.714,
        allowedRenderModes: ['full-card', 'artwork-only'],
        placeholder: { label: 'Card 02', colorGroup: 'sky', symbol: 'C2' },
      },
      {
        slotId: 'DIE_1_FACE_1',
        assetType: 'dice-face',
        aspectRatio: 1,
        allowedRenderModes: ['artwork-only'],
        placeholder: { label: 'Die 1', colorGroup: 'zinc', symbol: '1' },
      },
      {
        slotId: 'ICON_ATK',
        assetType: 'icon',
        aspectRatio: 1,
        allowedRenderModes: ['artwork-only'],
        placeholder: { label: 'ATK', colorGroup: 'crimson', symbol: 'ATK' },
      },
      {
        slotId: 'TOKEN_HP',
        assetType: 'token',
        aspectRatio: 1,
        allowedRenderModes: ['artwork-only'],
        placeholder: { label: 'HP', colorGroup: 'crimson', symbol: 'HP' },
      },
    ],
  });
}

async function runStorageContractSuite(createStorage: () => PackStorage): Promise<void> {
  const storage = createStorage();
  const slots = createTestSlots('reference-duel');
  const otherSlots = createTestSlots('other-game');
  const mocks = await generateMockPacks(slots);
  const otherMocks = await generateMockPacks(otherSlots);

  const artworkSummary = await storage.importPack(mocks.artworkOnly, 'reference-duel', 1);
  await storage.setActivePack('reference-duel', artworkSummary.packId);
  expect(await storage.getActivePackId('reference-duel')).toBe(artworkSummary.packId);

  const decodedArtwork = await decodeAndVerifyTgpPack(mocks.artworkOnly, 'reference-duel', 1);
  decodedArtwork.manifest.slotMappings.CARD_01!.sha256 = 'f'.repeat(64);
  const tamperedHashBytes = encodeTgpPack(decodedArtwork);

  // Review Focus #1: failed imports must reject and never corrupt or clear the active pack
  await expect(storage.importPack(tamperedHashBytes, 'reference-duel', 1)).rejects.toThrow(
    /CHECKSUM_MISMATCH/,
  );
  await expect(storage.importPack(otherMocks.artworkOnly, 'reference-duel', 1)).rejects.toThrow(
    /GAME_ID_MISMATCH/,
  );
  await expect(storage.importPack(new Uint8Array([1, 2, 3]), 'reference-duel', 1)).rejects.toThrow(
    /INVALID_ZIP/,
  );

  const stillActive = await storage.getActivePack('reference-duel');
  expect(stillActive?.manifest.packId).toBe(artworkSummary.packId);
  expect(stillActive?.manifest.defaultRenderMode).toBe('artwork-only');

  // Game namespace isolation
  const otherSummary = await storage.importPack(otherMocks.fullCard, 'other-game', 1);
  await storage.setActivePack('other-game', otherSummary.packId);
  expect((await storage.listPacks('reference-duel')).map((p) => p.packId)).toEqual([
    artworkSummary.packId,
  ]);
  expect((await storage.listPacks('other-game')).map((p) => p.packId)).toEqual([
    otherSummary.packId,
  ]);

  // Rejects activating an unknown pack and allows deactivating with null
  await expect(storage.setActivePack('reference-duel', 'non-existent-pack')).rejects.toThrow();
  await storage.setActivePack('reference-duel', null);
  expect(await storage.getActivePackId('reference-duel')).toBeNull();
  await storage.setActivePack('reference-duel', artworkSummary.packId);

  // Deleting the active pack clears activePackId for that game only
  await storage.deletePack('reference-duel', artworkSummary.packId);
  expect(await storage.getActivePackId('reference-duel')).toBeNull();
  expect(await storage.getActivePack('reference-duel')).toBeNull();
  expect(await storage.getActivePackId('other-game')).toBe(otherSummary.packId);
}

describe('PackStorage & AssetResolver (Review Focus #1)', () => {
  it('preserves active pack on invalid import and isolates namespaces in memory storage', async () => {
    await runStorageContractSuite(() => createMemoryPackStorage());
  });

  it('preserves active pack on invalid import and isolates namespaces in IndexedDB storage', async () => {
    const dbName = `test-asset-kit-${Math.random().toString(36).slice(2)}`;
    await runStorageContractSuite(() => createIdbPackStorage(dbName));
  });

  it('falls back cleanly to placeholders on partial50 pack and revokes URLs on dispose()', async () => {
    const slots = createTestSlots('reference-duel');
    const mocks = await generateMockPacks(slots);

    const placeholderResolver = createAssetResolver(slots, null);
    expect(placeholderResolver.getActivePackMeta()).toBeNull();
    expect(placeholderResolver.resolve('CARD_01')).toEqual({
      mode: 'placeholder',
      slot: slots.slots[0],
    });
    placeholderResolver.dispose();

    const partialPack = await decodeAndVerifyTgpPack(mocks.partial50, 'reference-duel', 1);
    const partialResolver = createAssetResolver(slots, partialPack);
    expect(partialResolver.getActivePackMeta()).toEqual({
      packId: partialPack.manifest.packId,
      renderMode: 'artwork-only',
    });

    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL');
    const hitCard = partialResolver.resolve('CARD_01');
    expect(hitCard.mode).toBe('pack');
    if (hitCard.mode === 'pack') {
      expect(hitCard.renderMode).toBe('artwork-only');
      expect(hitCard.objectUrl.length).toBeGreaterThan(0);
    }

    // Missing dice-face and icon fall back to placeholder
    expect(partialResolver.resolve('DIE_1_FACE_1')).toEqual({
      mode: 'placeholder',
      slot: slots.slots[2],
    });
    expect(partialResolver.resolve('ICON_ATK')).toEqual({
      mode: 'placeholder',
      slot: slots.slots[3],
    });

    partialResolver.dispose();
    if (hitCard.mode === 'pack' && hitCard.objectUrl.startsWith('blob:')) {
      expect(revokeSpy).toHaveBeenCalledWith(hitCard.objectUrl);
    }
    revokeSpy.mockRestore();

    // full-card pack preserves full-card on cards and clamps icon-only slots to allowed mode
    const fullPack = await decodeAndVerifyTgpPack(mocks.fullCard, 'reference-duel', 1);
    const fullResolver = createAssetResolver(slots, fullPack);
    const fullCardResolved = fullResolver.resolve('CARD_01');
    const fullIconResolved = fullResolver.resolve('ICON_ATK');
    expect(fullCardResolved.mode).toBe('pack');
    expect(fullIconResolved.mode).toBe('pack');
    if (fullCardResolved.mode === 'pack') {
      expect(fullCardResolved.renderMode).toBe('full-card');
    }
    if (fullIconResolved.mode === 'pack') {
      expect(fullIconResolved.renderMode).toBe('artwork-only');
    }
    fullResolver.dispose();

    // Unknown slot and cross-game pack rejection + data URL fallback when createObjectURL unavailable
    expect(() => placeholderResolver.resolve('MISSING_SLOT')).toThrow(/Unknown asset slot/);
    const otherSlots = createTestSlots('other-game');
    expect(() => createAssetResolver(otherSlots, fullPack)).toThrow(/GAME_ID_MISMATCH/);

    const originalCreateObjectURL = URL.createObjectURL;
    Object.defineProperty(URL, 'createObjectURL', { value: undefined, configurable: true });
    try {
      const dataUrlResolver = createAssetResolver(slots, fullPack);
      const dataResolved = dataUrlResolver.resolve('CARD_01');
      expect(dataResolved.mode).toBe('pack');
      if (dataResolved.mode === 'pack') {
        expect(dataResolved.objectUrl.startsWith('data:image/svg+xml;base64,')).toBe(true);
      }
      dataUrlResolver.dispose();
    } finally {
      Object.defineProperty(URL, 'createObjectURL', {
        value: originalCreateObjectURL,
        configurable: true,
      });
    }
  });

  it('constructs pure React SVG/HTML placeholder primitives without static images', () => {
    const slots = createTestSlots();
    const strings = createStringResolver(slots.defaultStrings);

    const cardEl = createElement(DefaultPlaceholderCard, { slot: slots.slots[0]!, strings });
    const diceEl = createElement(DefaultPlaceholderDiceFace, { slot: slots.slots[2]!, strings });
    const iconEl = createElement(DefaultPlaceholderIcon, { slot: slots.slots[3]!, strings });
    const tokenEl = createElement(DefaultPlaceholderToken, { slot: slots.slots[4]!, strings });

    expect(isValidElement(cardEl)).toBe(true);
    expect(isValidElement(diceEl)).toBe(true);
    expect(isValidElement(iconEl)).toBe(true);
    expect(isValidElement(tokenEl)).toBe(true);
  });
});
