import React, { useState } from 'react';
import type { AssetResolver, StringResolver } from '@factory/asset-kit';
import { CARD_DEFINITIONS, type PublicCardItem } from '@game/reference-duel-rules';
import { SlotGraphic, extractInlineSlotIds } from './asset-helpers.js';

const PLACEHOLDER_CARD_COLORS: Record<string, { bg: string; border: string; accent: string }> = {
  crimson: { bg: '#3f151d', border: '#f43f5e', accent: '#fda4af' },
  sky: { bg: '#0c2742', border: '#38bdf8', accent: '#7dd3fc' },
  amber: { bg: '#3f2708', border: '#f59e0b', accent: '#fcd34d' },
  emerald: { bg: '#0c3024', border: '#10b981', accent: '#6ee7b7' },
  indigo: { bg: '#1e1b4b', border: '#818cf8', accent: '#a5b4fc' },
  slate: { bg: '#1e293b', border: '#94a3b8', accent: '#cbd5e1' },
};

export interface CardInspectorProps {
  card: PublicCardItem;
  assetResolver: AssetResolver;
  stringResolver: StringResolver;
  onClose: () => void;
}

export const CardInspector: React.FC<CardInspectorProps> = ({
  card,
  assetResolver,
  stringResolver,
  onClose,
}) => {
  const spec = CARD_DEFINITIONS[card.cardId];
  const resolved = assetResolver.resolve(card.cardId);
  const title = stringResolver.getRaw(card.cardId) ?? resolved.slot.placeholder.label;
  const description = stringResolver.formatRaw(spec.effectSummaryTemplate);
  const inlineSlots = extractInlineSlotIds(spec.effectSummaryTemplate);
  const zonesText = spec.allowedZones
    .map((zoneId) => stringResolver.getRaw(zoneId) ?? zoneId)
    .join(', ');

  return (
    <aside
      data-testid="card-inspector"
      role="dialog"
      aria-label={`Card details: ${title}`}
      className="rounded-xl border border-sky-500/60 bg-slate-900 p-4 text-slate-100 shadow-lg"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <h4 className="text-base font-bold text-slate-50">{title}</h4>
          <p className="text-xs text-slate-400">
            Slot: {card.cardId} | Clause: {spec.clauseId} | Type: {spec.kind}
          </p>
        </div>
        <button
          type="button"
          data-testid="close-card-inspector"
          onClick={onClose}
          className="rounded border border-slate-600 px-2 py-1 text-xs text-slate-200 hover:bg-slate-800"
        >
          Close
        </button>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-4 text-sm">
        <span className="inline-flex items-center gap-1.5 font-semibold text-amber-300">
          <SlotGraphic
            slotId="TOKEN_RES"
            assetResolver={assetResolver}
            stringResolver={stringResolver}
            sizePx={18}
          />
          <span>Cost: {spec.cost}</span>
        </span>
        <span className="text-xs text-slate-300">Allowed Zones: {zonesText}</span>
      </div>

      <div className="mt-2 flex items-center gap-2 rounded-lg bg-slate-950/70 p-2.5 text-sm text-slate-200">
        {inlineSlots.map((slotId) => (
          <SlotGraphic
            key={slotId}
            slotId={slotId}
            assetResolver={assetResolver}
            stringResolver={stringResolver}
            sizePx={20}
          />
        ))}
        <span>{description}</span>
      </div>
    </aside>
  );
};

export interface CardViewProps {
  card: PublicCardItem;
  assetResolver: AssetResolver;
  stringResolver: StringResolver;
  interactive?: boolean;
  playable?: boolean;
  disabled?: boolean;
  onPlay?: (card: PublicCardItem) => void;
  onInspect?: (card: PublicCardItem) => void;
  testId?: string;
  faceTestId?: string;
  compact?: boolean;
}

export const CardView: React.FC<CardViewProps> = ({
  card,
  assetResolver,
  stringResolver,
  interactive = false,
  playable = false,
  disabled = false,
  onPlay,
  onInspect,
  testId,
  faceTestId,
  compact = false,
}) => {
  const [localInspectOpen, setLocalInspectOpen] = useState(false);

  const spec = CARD_DEFINITIONS[card.cardId];
  const resolved = assetResolver.resolve(card.cardId);
  const title = stringResolver.getRaw(card.cardId) ?? resolved.slot.placeholder.label;
  const description = stringResolver.formatRaw(spec.effectSummaryTemplate);
  const inlineSlots = extractInlineSlotIds(spec.effectSummaryTemplate);
  const kindLabel = spec.kind === 'permanent' ? 'Permanent' : 'Instant';
  const zonesText = spec.allowedZones
    .map((zoneId) => stringResolver.getRaw(zoneId) ?? zoneId)
    .join(', ');
  const structuredAriaLabel = `${title} | Cost: ${spec.cost} | ${kindLabel} (${zonesText}) | ${description}`;

  const widthClass = compact ? 'w-28' : 'w-40';
  const isFullCard = resolved.mode === 'pack' && resolved.renderMode === 'full-card';
  const renderMode = resolved.mode === 'placeholder' ? 'placeholder' : resolved.renderMode;
  const tone =
    PLACEHOLDER_CARD_COLORS[resolved.slot.placeholder.colorGroup] ?? PLACEHOLDER_CARD_COLORS.slate!;

  const handleInspect = (): void => {
    if (onInspect) {
      onInspect(card);
    } else {
      setLocalInspectOpen((prev) => !prev);
    }
  };

  const renderFaceInner = (): React.ReactNode => {
    if (isFullCard) {
      return (
        <img
          data-testid="card-full-img"
          src={resolved.objectUrl}
          alt={title}
          style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
        />
      );
    }

    return (
      <div
        className="flex h-full w-full flex-col justify-between gap-1.5 p-2 text-left"
        style={{
          backgroundColor: resolved.mode === 'placeholder' ? tone.bg : '#0f172a',
          color: '#f8fafc',
        }}
      >
        <div className="flex items-start justify-between gap-1">
          <span data-testid="card-overlay-title" className="text-xs font-bold leading-tight">
            {title}
          </span>
          <span
            className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-amber-500/20 px-1.5 py-0.5 text-[11px] font-bold text-amber-200"
            title={`Cost ${spec.cost}`}
          >
            <SlotGraphic
              slotId="TOKEN_RES"
              assetResolver={assetResolver}
              stringResolver={stringResolver}
              sizePx={12}
            />
            <span>{spec.cost}</span>
          </span>
        </div>

        <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-md bg-slate-950/60">
          {resolved.mode === 'pack' ? (
            <img
              data-testid="card-artwork-img"
              src={resolved.objectUrl}
              alt={title}
              style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
            />
          ) : (
            <svg viewBox="0 0 120 64" className="h-full w-full" aria-hidden="true">
              <rect
                x="6"
                y="4"
                width="108"
                height="56"
                rx="8"
                fill="none"
                stroke={tone.accent}
                strokeDasharray="4 3"
              />
              <text
                x="60"
                y="37"
                textAnchor="middle"
                fill="#f8fafc"
                fontSize="14"
                fontFamily="monospace"
                fontWeight="700"
              >
                {resolved.slot.placeholder.symbol ?? card.cardId}
              </text>
            </svg>
          )}
        </div>

        <div className="flex items-center gap-1 text-[11px] leading-snug text-slate-200">
          {inlineSlots.map((slotId) => (
            <SlotGraphic
              key={slotId}
              slotId={slotId}
              assetResolver={assetResolver}
              stringResolver={stringResolver}
              sizePx={14}
            />
          ))}
          <span className="min-w-0 break-words">{description}</span>
        </div>
      </div>
    );
  };

  const faceStyle: React.CSSProperties = {
    aspectRatio: String(resolved.slot.aspectRatio),
    borderRadius: '10px',
    overflow: 'hidden',
    border: isFullCard
      ? playable
        ? '2px solid #38bdf8'
        : '1px solid #334155'
      : `2px solid ${playable ? '#38bdf8' : tone.border}`,
    padding: 0,
    display: 'block',
    width: '100%',
  };

  return (
    <div data-testid={testId} className={`flex flex-col gap-1.5 ${widthClass}`}>
      {interactive ? (
        <button
          type="button"
          data-testid={faceTestId}
          data-slot-id={card.cardId}
          data-instance-id={card.instanceId}
          data-render-mode={renderMode}
          aria-label={structuredAriaLabel}
          disabled={disabled}
          onClick={() => onPlay?.(card)}
          style={faceStyle}
          className={`transition ${
            disabled
              ? 'cursor-not-allowed opacity-70'
              : 'cursor-pointer hover:-translate-y-0.5 hover:shadow-lg hover:shadow-sky-500/20'
          }`}
        >
          {renderFaceInner()}
        </button>
      ) : (
        <div
          data-testid={faceTestId}
          data-slot-id={card.cardId}
          data-instance-id={card.instanceId}
          data-render-mode={renderMode}
          aria-label={structuredAriaLabel}
          style={faceStyle}
        >
          {renderFaceInner()}
        </div>
      )}

      <div className="flex items-center justify-between gap-1">
        <button
          type="button"
          data-testid={`card-inspect-btn-${card.instanceId}`}
          aria-label={`Inspect ${title}`}
          onClick={handleInspect}
          className="w-full rounded border border-slate-700 bg-slate-900/90 px-2 py-0.5 text-[11px] text-slate-300 hover:border-sky-500/60 hover:text-white"
        >
          Inspect
        </button>
      </div>

      {!onInspect && localInspectOpen ? (
        <CardInspector
          card={card}
          assetResolver={assetResolver}
          stringResolver={stringResolver}
          onClose={() => setLocalInspectOpen(false)}
        />
      ) : null}
    </div>
  );
};
