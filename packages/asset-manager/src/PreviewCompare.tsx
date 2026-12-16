import React, { useEffect, useMemo, useState } from 'react';
import {
  createAssetResolver,
  createStringResolver,
  type GameSlotsManifest,
  type ResolvedAsset,
  type StringResolver,
  type TgpPackData,
} from '@factory/asset-kit';

export interface AssetManagerGameEntry {
  gameId: string;
  title: string;
  slots: GameSlotsManifest;
  renderPreview: (
    slotId: string,
    resolved: ResolvedAsset,
    strings: StringResolver,
  ) => React.ReactNode;
}

export interface PreviewCompareProps {
  game: AssetManagerGameEntry;
  selectedSlotId: string | null;
  previewPack: TgpPackData | null;
  isDraftDirty: boolean;
}

interface ResolvedPreviewPair {
  slotId: string;
  placeholderAsset: ResolvedAsset;
  packedAsset: ResolvedAsset;
}

export const PreviewCompare: React.FC<PreviewCompareProps> = ({
  game,
  selectedSlotId,
  previewPack,
  isDraftDirty,
}) => {
  const targetSlot = useMemo(
    () => game.slots.slots.find((slot) => slot.slotId === selectedSlotId) ?? game.slots.slots[0] ?? null,
    [game.slots.slots, selectedSlotId],
  );

  const [resolvedPair, setResolvedPair] = useState<ResolvedPreviewPair | null>(null);

  useEffect(() => {
    if (!targetSlot) {
      setResolvedPair(null);
      return undefined;
    }
    const placeholderResolver = createAssetResolver(game.slots, null);
    const packedResolver = createAssetResolver(game.slots, previewPack);
    setResolvedPair({
      slotId: targetSlot.slotId,
      placeholderAsset: placeholderResolver.resolve(targetSlot.slotId),
      packedAsset: packedResolver.resolve(targetSlot.slotId),
    });
    return () => {
      placeholderResolver.dispose();
      packedResolver.dispose();
    };
  }, [game.slots, previewPack, targetSlot]);

  const placeholderStrings = useMemo(
    () => createStringResolver(game.slots.defaultStrings),
    [game.slots.defaultStrings],
  );
  const packedStrings = useMemo(
    () => createStringResolver(game.slots.defaultStrings, previewPack?.strings),
    [game.slots.defaultStrings, previewPack],
  );

  if (!targetSlot) {
    return (
      <section style={{ padding: '12px', color: '#94a3b8' }}>
        No slots declared for this game.
      </section>
    );
  }

  const fallbackPlaceholder: ResolvedAsset = { mode: 'placeholder', slot: targetSlot };
  const matchesCurrent = resolvedPair?.slotId === targetSlot.slotId;
  const placeholderAsset = matchesCurrent ? resolvedPair.placeholderAsset : fallbackPlaceholder;
  const packedAsset = matchesCurrent ? resolvedPair.packedAsset : fallbackPlaceholder;
  const packedModeLabel =
    packedAsset.mode === 'placeholder' ? 'placeholder fallback' : packedAsset.renderMode;

  return (
    <section
      style={{
        border: '1px solid #334155',
        borderRadius: '10px',
        padding: '12px',
        backgroundColor: '#0f172a',
        color: '#f8fafc',
        display: 'flex',
        flexDirection: 'column',
        gap: '10px',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <h3 style={{ margin: 0, fontSize: '15px' }}>
          Side-by-Side Preview: {targetSlot.slotId}
        </h3>
        <span style={{ fontSize: '12px', color: '#94a3b8' }}>
          {isDraftDirty ? 'Live Draft Preview' : 'Stored Active State'}
        </span>
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(2, minmax(180px, 1fr))',
          gap: '12px',
          alignItems: 'start',
        }}
      >
        <div
          style={{
            border: '1px solid #1e293b',
            borderRadius: '8px',
            padding: '10px',
            backgroundColor: '#111827',
          }}
        >
          <div style={{ fontSize: '12px', fontWeight: 700, color: '#94a3b8', marginBottom: '8px' }}>
            Placeholder Baseline
          </div>
          <div data-testid="am-preview-placeholder" style={{ maxWidth: '240px' }}>
            {game.renderPreview(targetSlot.slotId, placeholderAsset, placeholderStrings)}
          </div>
        </div>

        <div
          style={{
            border: '1px solid #1e293b',
            borderRadius: '8px',
            padding: '10px',
            backgroundColor: '#111827',
          }}
        >
          <div style={{ fontSize: '12px', fontWeight: 700, color: '#38bdf8', marginBottom: '8px' }}>
            Resource Pack ({packedModeLabel})
          </div>
          <div data-testid="am-preview-packed" style={{ maxWidth: '240px' }}>
            {game.renderPreview(targetSlot.slotId, packedAsset, packedStrings)}
          </div>
        </div>
      </div>
    </section>
  );
};
