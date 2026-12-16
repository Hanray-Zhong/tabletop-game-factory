import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import rawJson from '../slots.json' with { type: 'json' };
import {
  createAssetResolver,
  createStringResolver,
  decodeAndVerifyTgpPack,
  generateMockPacks,
  validateSlotsManifest,
} from '@factory/asset-kit';
import {
  REFERENCE_DUEL_SLOTS,
  ReferenceDuelPlaceholderRegistry,
  renderReferenceDuelSlotPreview,
} from '../src/index.js';

function collectText(node: ReactNode): string[] {
  const out: string[] = [];
  const walk = (item: ReactNode): void => {
    if (item === null || item === undefined || typeof item === 'boolean') return;
    if (typeof item === 'string' || typeof item === 'number') {
      out.push(String(item));
      return;
    }
    if (Array.isArray(item)) {
      for (const child of item) walk(child);
      return;
    }
    if (isValidElement(item)) {
      const el = item as ReactElement<{ children?: ReactNode }>;
      if (el.props?.children !== undefined) walk(el.props.children);
    }
  };
  walk(node);
  return out;
}

describe('Reference Duel Assets & Slots Contract', () => {
  it('validates 22 slots across 7 asset types and keeps slots.json in sync', () => {
    const validated = validateSlotsManifest(REFERENCE_DUEL_SLOTS);
    expect(validated).toEqual(rawJson);
    expect(validated.slots).toHaveLength(22);

    const typeCounts = new Map<string, number>();
    for (const slot of validated.slots) {
      typeCounts.set(slot.assetType, (typeCounts.get(slot.assetType) ?? 0) + 1);
    }
    expect(typeCounts.get('card')).toBe(6);
    expect(typeCounts.get('dice-face')).toBe(6);
    expect(typeCounts.get('icon')).toBe(3);
    expect(typeCounts.get('token')).toBe(3);
    expect(typeCounts.get('board-zone')).toBe(2);
    expect(typeCounts.get('board')).toBe(1);
    expect(typeCounts.get('background')).toBe(1);

    const board = validated.slots.find((s) => s.slotId === 'BOARD_MAIN');
    expect(board?.hotspots).toHaveLength(2);
  });

  it('generates valid synthetic .tgp packs and renders placeholder, artwork-only, and full-card previews without JSX double-escaping', async () => {
    const mocks = await generateMockPacks(REFERENCE_DUEL_SLOTS);
    const artworkPack = await decodeAndVerifyTgpPack(mocks.artworkOnly, 'reference-duel', 1);
    const fullCardPack = await decodeAndVerifyTgpPack(mocks.fullCard, 'reference-duel', 1);

    const strings = createStringResolver(REFERENCE_DUEL_SLOTS.defaultStrings, {
      CARD_01: "Custom <Blade> & 'Strike'",
      ICON_ATK: 'Power <ATK>',
    });

    const placeholderResolver = createAssetResolver(REFERENCE_DUEL_SLOTS, null);
    for (const slot of REFERENCE_DUEL_SLOTS.slots) {
      const resolved = placeholderResolver.resolve(slot.slotId);
      const element = renderReferenceDuelSlotPreview(slot.slotId, resolved, strings);
      expect(isValidElement(element)).toBe(true);
    }
    const cardPlaceholder = renderReferenceDuelSlotPreview(
      'CARD_01',
      placeholderResolver.resolve('CARD_01'),
      strings,
    );
    const placeholderText = collectText(cardPlaceholder).join(' ');
    expect(placeholderText).toContain("Custom <Blade> & 'Strike'");
    expect(placeholderText).not.toContain('&lt;');
    expect(placeholderText).not.toContain('&amp;');
    placeholderResolver.dispose();

    const artworkResolver = createAssetResolver(REFERENCE_DUEL_SLOTS, artworkPack);
    const artworkCard = renderReferenceDuelSlotPreview(
      'CARD_01',
      artworkResolver.resolve('CARD_01'),
      strings,
    );
    expect(collectText(artworkCard).join(' ')).toContain("Custom <Blade> & 'Strike'");
    artworkResolver.dispose();

    const fullCardResolver = createAssetResolver(REFERENCE_DUEL_SLOTS, fullCardPack);
    const fullCardEl = renderReferenceDuelSlotPreview(
      'CARD_01',
      fullCardResolver.resolve('CARD_01'),
      strings,
    ) as ReactElement<{ 'aria-label'?: string; 'data-render-mode'?: string }>;
    expect(fullCardEl.props['data-render-mode']).toBe('full-card');
    expect(fullCardEl.props['aria-label']).toContain("Custom <Blade> & 'Strike'");
    expect(collectText(fullCardEl)).toEqual([]);
    fullCardResolver.dispose();

    expect(Object.keys(ReferenceDuelPlaceholderRegistry.byAssetType)).toEqual(
      expect.arrayContaining([
        'card',
        'dice-face',
        'icon',
        'token',
        'board-zone',
        'board',
        'background',
      ]),
    );
  });
});
