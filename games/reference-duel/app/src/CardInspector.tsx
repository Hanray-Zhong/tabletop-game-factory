import React from 'react';
import type { AssetResolver, StringResolver } from '@factory/asset-kit';
import { CARD_DEFINITIONS, type PublicCardItem } from '@game/reference-duel-rules';
import { SlotGraphic, extractInlineSlotIds } from './asset-helpers.js';
import { appI18n, resolveZoneName } from './locales/zh-CN.js';

export interface CardInspectorProps {
  card: PublicCardItem;
  assetResolver: AssetResolver;
  stringResolver: StringResolver;
  interactive?: boolean;
  onClose: () => void;
}

export const CardInspector: React.FC<CardInspectorProps> = ({
  card,
  assetResolver,
  stringResolver,
  interactive = true,
  onClose,
}) => {
  const spec = CARD_DEFINITIONS[card.cardId];
  const resolved = assetResolver.resolve(card.cardId);
  const title = stringResolver.getRaw(card.cardId) ?? resolved.slot.placeholder.label;
  const description = stringResolver.formatRaw(spec.effectSummaryTemplate);
  const inlineSlots = extractInlineSlotIds(spec.effectSummaryTemplate);
  const zonesText = spec.allowedZones
    .map((zoneId) => resolveZoneName(zoneId, stringResolver))
    .join(appI18n.t('zoneLabelSeparator'));
  const kindLabel =
    spec.kind === 'permanent' ? appI18n.t('cardKindPermanent') : appI18n.t('cardKindInstant');

  return (
    <aside
      data-testid="card-inspector"
      role="dialog"
      aria-label={appI18n.t('cardInspectTitle', { title })}
      className={`${
        interactive ? 'pointer-events-auto' : 'pointer-events-none'
      } h-full max-h-full w-full overflow-y-auto rounded-2xl border border-amber-500/45 bg-slate-950/92 p-3 text-slate-100 shadow-2xl backdrop-blur-md`}
    >
      <div className="flex items-center justify-between gap-2">
        <h4 className="min-w-0 truncate text-sm font-bold text-amber-100">{title}</h4>
        <button
          type="button"
          data-testid="close-card-inspector"
          onClick={onClose}
          className="shrink-0 rounded-md border border-slate-700 bg-slate-900 px-2 py-0.5 text-[11px] font-semibold text-slate-300 hover:bg-slate-800 hover:text-white"
        >
          {appI18n.t('closeBtn')}
        </button>
      </div>

      <div className="mt-1.5 flex flex-wrap gap-1.5" data-testid="card-inspector-meta">
        <span className="whitespace-nowrap rounded border border-slate-700/70 bg-slate-900/90 px-1.5 py-0.5 text-[10px] text-slate-300">
          {appI18n.t('cardMetaSlotChip', { slotId: card.cardId })}
        </span>
        <span className="whitespace-nowrap rounded border border-slate-700/70 bg-slate-900/90 px-1.5 py-0.5 text-[10px] text-slate-300">
          {appI18n.t('cardMetaClauseChip', { clauseId: spec.clauseId })}
        </span>
        <span className="whitespace-nowrap rounded border border-slate-700/70 bg-slate-900/90 px-1.5 py-0.5 text-[10px] text-slate-300">
          {appI18n.t('cardMetaKindChip', { kind: kindLabel })}
        </span>
      </div>

      <div className="mt-2.5 flex flex-wrap items-center gap-3 text-xs">
        <span className="inline-flex items-center gap-1.5 font-semibold text-amber-300">
          <SlotGraphic
            slotId="TOKEN_RES"
            assetResolver={assetResolver}
            stringResolver={stringResolver}
            sizePx={16}
          />
          <span>{appI18n.t('cardCostLabel', { cost: spec.cost })}</span>
        </span>
        <span className="text-[11px] text-slate-300">
          {appI18n.t('cardZonesLabel', { zones: zonesText })}
        </span>
      </div>

      <div className="mt-2 flex items-center gap-2 rounded-xl border border-slate-800 bg-slate-900/80 p-2.5 text-xs text-slate-200">
        {inlineSlots.map((slotId) => (
          <SlotGraphic
            key={slotId}
            slotId={slotId}
            assetResolver={assetResolver}
            stringResolver={stringResolver}
            sizePx={18}
          />
        ))}
        <span className="leading-relaxed">{description}</span>
      </div>
    </aside>
  );
};
