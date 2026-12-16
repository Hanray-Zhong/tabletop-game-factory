import React, { useEffect, useRef, isValidElement, type ReactElement, type ReactNode } from 'react';
import { act, render, cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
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
  mountReferenceDuelSlotPreview,
  renderReferenceDuelSlotPreview,
} from '../src/index.js';

afterEach(() => {
  cleanup();
});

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
  it('validates 22 slots across 7 asset types, zh-CN neutral defaultStrings, and keeps slots.json in sync', () => {
    const validated = validateSlotsManifest(REFERENCE_DUEL_SLOTS);
    expect(validated).toEqual(rawJson);
    expect(validated.slots).toHaveLength(22);

    expect(validated.defaultStrings.GAME_TITLE).toBe('参考对决');
    expect(validated.defaultStrings.CARD_01).toBe('卡牌 01');
    expect(validated.defaultStrings.CARD_06).toBe('卡牌 06');
    expect(validated.defaultStrings.TOKEN_HP).toBe('生命');
    expect(validated.defaultStrings.TOKEN_RES).toBe('资源');
    expect(validated.defaultStrings.TOKEN_SHD).toBe('护盾');
    expect(validated.defaultStrings.ZONE_FRONTLINE).toBe('前线区');
    expect(validated.defaultStrings.ZONE_RESERVE).toBe('后备区');
    expect(validated.defaultStrings.BOARD_MAIN).toBe('主棋盘');
    expect(validated.defaultStrings.BG_TABLE).toBe('桌面背景');

    const typeCounts = new Map<string, number>();
    for (const slot of validated.slots) {
      typeCounts.set(slot.assetType, (typeCounts.get(slot.assetType) ?? 0) + 1);
      expect(slot.placeholder.label).toMatch(/[\u4e00-\u9fff]/);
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

  it('mounts framework-agnostic slot preview via mountReferenceDuelSlotPreview, updates in place, and unmounts cleanly including under StrictMode', async () => {
    const mocks = await generateMockPacks(REFERENCE_DUEL_SLOTS);
    const artworkPack = await decodeAndVerifyTgpPack(mocks.artworkOnly, 'reference-duel', 1);
    const fullCardPack = await decodeAndVerifyTgpPack(mocks.fullCard, 'reference-duel', 1);

    const placeholderResolver = createAssetResolver(REFERENCE_DUEL_SLOTS, null);
    const artworkResolver = createAssetResolver(REFERENCE_DUEL_SLOTS, artworkPack);
    const fullCardResolver = createAssetResolver(REFERENCE_DUEL_SLOTS, fullCardPack);

    const defaultStrings = createStringResolver(REFERENCE_DUEL_SLOTS.defaultStrings);
    const customStrings = createStringResolver(REFERENCE_DUEL_SLOTS.defaultStrings, {
      CARD_01: '定制卡牌 01',
    });

    const container = document.createElement('div');
    document.body.appendChild(container);

    let handle!: ReturnType<typeof mountReferenceDuelSlotPreview>;
    await act(async () => {
      handle = mountReferenceDuelSlotPreview(container, {
        gameId: 'reference-duel',
        slotId: 'CARD_01',
        resolved: placeholderResolver.resolve('CARD_01'),
        strings: defaultStrings,
      });
    });

    const initialNode = container.querySelector('[data-slot-id="CARD_01"]');
    expect(initialNode?.getAttribute('data-render-mode')).toBe('placeholder');
    expect(container.textContent).toContain('卡牌 01');

    // Update in place on the same root -> switches to artwork-only pack mode
    await act(async () => {
      handle.update({
        gameId: 'reference-duel',
        slotId: 'CARD_01',
        resolved: artworkResolver.resolve('CARD_01'),
        strings: customStrings,
      });
    });

    const updatedNode = container.querySelector('[data-slot-id="CARD_01"]');
    expect(updatedNode?.getAttribute('data-render-mode')).toBe('artwork-only');
    expect(container.textContent).toContain('定制卡牌 01');
    expect(container.querySelector('img')).not.toBeNull();

    // Update in place -> switches to full-card pack mode
    await act(async () => {
      handle.update({
        gameId: 'reference-duel',
        slotId: 'CARD_01',
        resolved: fullCardResolver.resolve('CARD_01'),
        strings: customStrings,
      });
    });

    const fullNode = container.querySelector('[data-slot-id="CARD_01"]');
    expect(fullNode?.getAttribute('data-render-mode')).toBe('full-card');
    expect(fullNode?.getAttribute('aria-label')).toContain('定制卡牌 01');

    await act(async () => {
      handle.unmount();
    });
    expect(container.innerHTML).toBe('');

    // Verify StrictMode mount -> cleanup -> remount works cleanly without throwing
    function StrictHost() {
      const ref = useRef<HTMLDivElement | null>(null);
      useEffect(() => {
        if (!ref.current) return;
        const h = mountReferenceDuelSlotPreview(ref.current, {
          gameId: 'reference-duel',
          slotId: 'CARD_02',
          resolved: placeholderResolver.resolve('CARD_02'),
          strings: defaultStrings,
        });
        return () => h.unmount();
      }, []);
      return React.createElement('div', { ref, 'data-testid': 'strict-slot-host' });
    }

    const strictResult = render(React.createElement(React.StrictMode, null, React.createElement(StrictHost)));
    await act(async () => {
      await Promise.resolve();
    });
    expect(strictResult.getByTestId('strict-slot-host').textContent).toContain('卡牌 02');
    strictResult.unmount();

    placeholderResolver.dispose();
    artworkResolver.dispose();
    fullCardResolver.dispose();
    container.remove();
  });
});
