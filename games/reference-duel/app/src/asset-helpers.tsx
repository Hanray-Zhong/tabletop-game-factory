import React from 'react';
import type { AssetResolver, StringResolver } from '@factory/asset-kit';
import {
  REFERENCE_DUEL_SLOTS,
  renderPlaceholderForSlot,
} from '@game/reference-duel-assets';

const INLINE_GRAPHIC_SLOT_IDS = new Set(
  REFERENCE_DUEL_SLOTS.slots
    .filter((slot) => slot.assetType === 'icon' || slot.assetType === 'token')
    .map((slot) => slot.slotId),
);

const TEMPLATE_TOKEN_RE = /\{\{([^{}]+)\}\}/g;

export function extractInlineSlotIds(template: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  for (const match of template.matchAll(TEMPLATE_TOKEN_RE)) {
    const key = match[1];
    if (key && INLINE_GRAPHIC_SLOT_IDS.has(key) && !seen.has(key)) {
      seen.add(key);
      found.push(key);
    }
  }
  return found;
}

export interface SlotGraphicProps {
  slotId: string;
  assetResolver: AssetResolver;
  stringResolver: StringResolver;
  sizePx?: number;
  badge?: string | number;
  className?: string;
  testId?: string;
}

export const SlotGraphic: React.FC<SlotGraphicProps> = ({
  slotId,
  assetResolver,
  stringResolver,
  sizePx = 24,
  badge,
  className,
  testId,
}) => {
  const resolved = assetResolver.resolve(slotId);
  const label = stringResolver.getRaw(slotId) ?? resolved.slot.placeholder.label;

  if (resolved.mode === 'pack') {
    return (
      <img
        src={resolved.objectUrl}
        alt={label}
        data-testid={testId}
        data-slot-id={slotId}
        data-asset-type={resolved.slot.assetType}
        data-render-mode={resolved.renderMode}
        className={className}
        style={{
          width: `${sizePx}px`,
          height: `${sizePx}px`,
          objectFit: 'contain',
          display: 'inline-block',
          flexShrink: 0,
        }}
      />
    );
  }

  return (
    <span
      data-testid={testId}
      className={className}
      style={{
        width: `${sizePx}px`,
        height: `${sizePx}px`,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
      }}
    >
      {renderPlaceholderForSlot(resolved.slot, stringResolver, badge)}
    </span>
  );
};
