import { describe, expect, it } from 'vitest';
import {
  decodeAndVerifyTgpPack,
  generateMockPacks,
  validateSlotsManifest,
  type GameSlotsManifest,
} from '../src/index.js';

function createSampleSlots(): GameSlotsManifest {
  return validateSlotsManifest({
    gameId: 'reference-duel',
    schemaVersion: 1,
    defaultStrings: {
      CARD_01: 'Strike Card',
      CARD_02: 'Guard Card',
      CARD_03: 'Supply Card',
      CARD_04: 'Frontline Unit',
      DIE_1_FACE_1: 'Die Face 1',
      DIE_1_FACE_2: 'Die Face 2',
      ICON_ATK: 'Attack',
      ICON_SHD: 'Shield',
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
        slotId: 'CARD_03',
        assetType: 'card',
        aspectRatio: 0.714,
        allowedRenderModes: ['full-card', 'artwork-only'],
        placeholder: { label: 'Card 03', colorGroup: 'amber', symbol: 'C3' },
      },
      {
        slotId: 'CARD_04',
        assetType: 'card',
        aspectRatio: 0.714,
        allowedRenderModes: ['full-card', 'artwork-only'],
        placeholder: { label: 'Card 04', colorGroup: 'emerald', symbol: 'C4' },
      },
      {
        slotId: 'DIE_1_FACE_1',
        assetType: 'dice-face',
        aspectRatio: 1,
        allowedRenderModes: ['artwork-only'],
        placeholder: { label: 'Die 1', colorGroup: 'zinc', symbol: '1' },
      },
      {
        slotId: 'DIE_1_FACE_2',
        assetType: 'dice-face',
        aspectRatio: 1,
        allowedRenderModes: ['artwork-only'],
        placeholder: { label: 'Die 2', colorGroup: 'zinc', symbol: '2' },
      },
      {
        slotId: 'ICON_ATK',
        assetType: 'icon',
        aspectRatio: 1,
        allowedRenderModes: ['artwork-only'],
        placeholder: { label: 'ATK', colorGroup: 'crimson', symbol: 'ATK' },
      },
      {
        slotId: 'ICON_SHD',
        assetType: 'icon',
        aspectRatio: 1,
        allowedRenderModes: ['artwork-only'],
        placeholder: { label: 'SHD', colorGroup: 'sky', symbol: 'SHD' },
      },
      {
        slotId: 'TOKEN_HP',
        assetType: 'token',
        aspectRatio: 1,
        allowedRenderModes: ['artwork-only'],
        placeholder: { label: 'HP', colorGroup: 'crimson', symbol: 'HP' },
      },
      {
        slotId: 'BOARD_MAIN',
        assetType: 'board',
        aspectRatio: 1.5,
        allowedRenderModes: ['artwork-only'],
        placeholder: { label: 'Board', colorGroup: 'slate' },
      },
    ],
  });
}

describe('generateMockPacks', () => {
  it('generates three valid .tgp packs (artworkOnly, fullCard, partial50) with zero-copyright labeled SVGs', async () => {
    const slots = createSampleSlots();
    const first = await generateMockPacks(slots);
    const second = await generateMockPacks(slots);

    const artworkPack = await decodeAndVerifyTgpPack(first.artworkOnly, slots.gameId, slots.schemaVersion);
    const fullCardPack = await decodeAndVerifyTgpPack(first.fullCard, slots.gameId, slots.schemaVersion);
    const partialPack = await decodeAndVerifyTgpPack(first.partial50, slots.gameId, slots.schemaVersion);
    const partialPackRepeat = await decodeAndVerifyTgpPack(
      second.partial50,
      slots.gameId,
      slots.schemaVersion,
    );

    expect(artworkPack.manifest.defaultRenderMode).toBe('artwork-only');
    expect(Object.keys(artworkPack.images)).toHaveLength(slots.slots.length);
    expect(artworkPack.strings.CARD_01).toBe('[MOCK] Strike Card');

    const cardSvg = new TextDecoder().decode(artworkPack.images.CARD_01?.bytes);
    expect(cardSvg).toContain('<svg');
    expect(cardSvg).toContain('CARD_01');

    expect(fullCardPack.manifest.defaultRenderMode).toBe('full-card');
    expect(Object.keys(fullCardPack.images)).toHaveLength(slots.slots.length);

    const partialKeys = Object.keys(partialPack.images);
    expect(partialKeys).toEqual(Object.keys(partialPackRepeat.images));
    expect(partialKeys.length).toBe(Math.floor(slots.slots.length / 2));

    const diceIds = slots.slots.filter((s) => s.assetType === 'dice-face').map((s) => s.slotId);
    const iconIds = slots.slots.filter((s) => s.assetType === 'icon').map((s) => s.slotId);
    expect(diceIds.some((id) => !partialPack.images[id])).toBe(true);
    expect(iconIds.some((id) => !partialPack.images[id])).toBe(true);
  });

  it('omits at least one dice-face and one icon even in a minimal 4-slot manifest', async () => {
    const minimal = validateSlotsManifest({
      gameId: 'mini',
      schemaVersion: 1,
      defaultStrings: { CARD_01: 'C1', CARD_02: 'C2' },
      slots: [
        {
          slotId: 'CARD_01',
          assetType: 'card',
          aspectRatio: 0.714,
          allowedRenderModes: ['full-card', 'artwork-only'],
          placeholder: { label: 'C1', colorGroup: 'amber' },
        },
        {
          slotId: 'CARD_02',
          assetType: 'card',
          aspectRatio: 0.714,
          allowedRenderModes: ['full-card', 'artwork-only'],
          placeholder: { label: 'C2', colorGroup: 'amber' },
        },
        {
          slotId: 'DIE_1_FACE_1',
          assetType: 'dice-face',
          aspectRatio: 1,
          allowedRenderModes: ['artwork-only'],
          placeholder: { label: 'D1', colorGroup: 'zinc' },
        },
        {
          slotId: 'ICON_ATK',
          assetType: 'icon',
          aspectRatio: 1,
          allowedRenderModes: ['artwork-only'],
          placeholder: { label: 'ATK', colorGroup: 'crimson' },
        },
      ],
    });

    const packs = await generateMockPacks(minimal);
    const partial = await decodeAndVerifyTgpPack(packs.partial50, 'mini', 1);
    expect(partial.images.DIE_1_FACE_1).toBeUndefined();
    expect(partial.images.ICON_ATK).toBeUndefined();
    expect(Object.keys(partial.images).length).toBeGreaterThanOrEqual(1);
  });
});
