import 'fake-indexeddb/auto';
import { deleteDB, openDB } from 'idb';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import {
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
import {
  DefaultPlaceholderCard,
  DefaultPlaceholderDiceFace,
  DefaultPlaceholderIcon,
  DefaultPlaceholderToken,
} from '../src/react.js';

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

  it('recovers and retries IndexedDB openDB after a transient open rejection', async () => {
    const dbName = `test-asset-kit-retry-${Math.random().toString(36).slice(2)}`;
    const higherVersionDb = await openDB(dbName, 2);
    higherVersionDb.close();

    const storage = createIdbPackStorage(dbName);
    await expect(storage.listPacks('reference-duel')).rejects.toThrow(/version/i);

    // Clear the conflicting v2 database so the next openDB(dbName, 1) attempt can succeed
    await deleteDB(dbName);

    // Must retry openDB rather than staying permanently bricked on the cached rejection
    await expect(storage.listPacks('reference-duel')).resolves.toEqual([]);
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
      expect(hitCard.mimeType).toBe('image/svg+xml');
      expect(hitCard.bytes).toEqual(partialPack.images.CARD_01?.bytes);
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

  it('invokes all 4 placeholder components at runtime without JSX double-escaping or static images', () => {
    const slots = validateSlotsManifest({
      gameId: 'placeholder-test',
      schemaVersion: 1,
      defaultStrings: {
        CARD_01: 'Neutral Card',
        ICON_ATK: 'Attack <1>',
      },
      slots: [
        {
          slotId: 'CARD_01',
          assetType: 'card',
          aspectRatio: 0.714,
          allowedRenderModes: ['full-card', 'artwork-only'],
          placeholder: {
            label: 'Fallback Card',
            colorGroup: 'crimson',
            symbol: 'C1',
            descriptionTemplate: 'Deal 2 {{ICON_ATK}} & {{MISSING}}',
          },
        },
        {
          slotId: 'DIE_1_FACE_5',
          assetType: 'dice-face',
          aspectRatio: 1,
          allowedRenderModes: ['artwork-only'],
          placeholder: { label: 'Die 5', colorGroup: 'zinc', symbol: '5' },
        },
        {
          slotId: 'DIE_SPECIAL',
          assetType: 'dice-face',
          aspectRatio: 1,
          allowedRenderModes: ['artwork-only'],
          placeholder: { label: 'Die Star', colorGroup: 'zinc', symbol: 'STAR' },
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

    const strings = createStringResolver(slots.defaultStrings, {
      CARD_01: "Hero's <Blade> & Shield",
      ICON_ATK: "Strike's <2>",
      TOKEN_HP: 'HP & Max',
    });

    function collectTreeInfo(node: ReactNode): { texts: string[]; types: unknown[] } {
      const texts: string[] = [];
      const types: unknown[] = [];
      const walk = (item: ReactNode): void => {
        if (item === null || item === undefined || typeof item === 'boolean') return;
        if (typeof item === 'string' || typeof item === 'number') {
          texts.push(String(item));
          return;
        }
        if (Array.isArray(item)) {
          for (const child of item) walk(child);
          return;
        }
        if (isValidElement(item)) {
          const el = item as ReactElement<{ children?: ReactNode }>;
          types.push(el.type);
          if (el.props && el.props.children !== undefined) {
            walk(el.props.children);
          }
        }
      };
      walk(node);
      return { texts, types };
    }

    const cardEl = DefaultPlaceholderCard({ slot: slots.slots[0]!, strings, badge: 3 });
    expect(isValidElement(cardEl)).toBe(true);
    expect(cardEl.props['aria-label']).toBe("Hero's <Blade> & Shield");
    expect(cardEl.props['data-render-mode']).toBe('placeholder');
    const cardTree = collectTreeInfo(cardEl);
    expect(cardTree.types).not.toContain('img');
    expect(cardTree.texts).toContain("Hero's <Blade> & Shield");
    expect(cardTree.texts).toContain("Deal 2 Strike's <2> & [MISSING]");
    expect(cardTree.texts.join(' ')).not.toContain('&lt;');
    expect(cardTree.texts.join(' ')).not.toContain('&amp;');
    expect(cardTree.texts.join(' ')).not.toContain('&#39;');

    const dicePipsEl = DefaultPlaceholderDiceFace({ slot: slots.slots[1]!, strings });
    expect(isValidElement(dicePipsEl)).toBe(true);
    expect(dicePipsEl.props['aria-label']).toBe('Die 5');
    const dicePipsTree = collectTreeInfo(dicePipsEl);
    expect(dicePipsTree.types.filter((t) => t === 'circle')).toHaveLength(5);

    const diceSymbolEl = DefaultPlaceholderDiceFace({ slot: slots.slots[2]!, strings });
    expect(collectTreeInfo(diceSymbolEl).texts).toContain('STAR');

    const iconEl = DefaultPlaceholderIcon({ slot: slots.slots[3]!, strings });
    expect(iconEl.props['aria-label']).toBe("Strike's <2>");
    expect(collectTreeInfo(iconEl).texts).toContain('ATK');

    const tokenEl = DefaultPlaceholderToken({ slot: slots.slots[4]!, strings, badge: 9 });
    expect(tokenEl.props['aria-label']).toBe('HP & Max');
    expect(collectTreeInfo(tokenEl).texts).toContain('9');
  });

  it('guards Object.prototype keys like constructor/toString in AssetResolver and placeholders', async () => {
    const protoSlots = validateSlotsManifest({
      gameId: 'proto-guard',
      schemaVersion: 1,
      defaultStrings: { CARD_01: 'Card 01' },
      slots: [
        {
          slotId: 'CARD_01',
          assetType: 'card',
          aspectRatio: 0.714,
          allowedRenderModes: ['artwork-only'],
          placeholder: { label: 'Card 01', colorGroup: 'crimson' },
        },
        {
          slotId: 'constructor',
          assetType: 'card',
          aspectRatio: 0.714,
          allowedRenderModes: ['artwork-only'],
          placeholder: { label: 'Constructor Slot', colorGroup: 'constructor' },
        },
        {
          slotId: 'toString',
          assetType: 'icon',
          aspectRatio: 1,
          allowedRenderModes: ['artwork-only'],
          placeholder: { label: 'ToString Slot', colorGroup: 'toString' },
        },
      ],
    });

    const partialMocks = await generateMockPacks(
      validateSlotsManifest({
        gameId: 'proto-guard',
        schemaVersion: 1,
        defaultStrings: { CARD_01: 'Card 01' },
        slots: [protoSlots.slots[0]!],
      }),
    );
    const pack = await decodeAndVerifyTgpPack(partialMocks.artworkOnly, 'proto-guard', 1);
    const resolver = createAssetResolver(protoSlots, pack);

    expect(resolver.resolve('constructor')).toEqual({
      mode: 'placeholder',
      slot: protoSlots.slots[1],
    });
    expect(resolver.resolve('toString')).toEqual({
      mode: 'placeholder',
      slot: protoSlots.slots[2],
    });
    resolver.dispose();

    const cardEl = DefaultPlaceholderCard({ slot: protoSlots.slots[1]! });
    expect(cardEl.props.style?.backgroundColor).toBe('#1f2937');
    expect(cardEl.props.style?.border).toBe('2px solid #9ca3af');
  });
});
