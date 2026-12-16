import type { CSSProperties } from 'react';
import type { AssetSlotSpec } from './schema.js';
import type { StringResolver } from './strings.js';

export interface PlaceholderPrimitiveProps {
  slot: AssetSlotSpec;
  strings?: StringResolver;
  titleOverride?: string;
  descriptionOverride?: string;
  badge?: string | number;
  className?: string;
  'data-testid'?: string;
}

interface PlaceholderTone {
  bg: string;
  border: string;
  text: string;
  accent: string;
}

const TONE_BY_GROUP: Record<string, PlaceholderTone> = {
  crimson: { bg: '#3f151d', border: '#f43f5e', text: '#fff1f2', accent: '#fda4af' },
  sky: { bg: '#0c2742', border: '#38bdf8', text: '#f0f9ff', accent: '#7dd3fc' },
  amber: { bg: '#3f2708', border: '#f59e0b', text: '#fffbeb', accent: '#fcd34d' },
  emerald: { bg: '#0c3024', border: '#10b981', text: '#ecfdf5', accent: '#6ee7b7' },
  indigo: { bg: '#1e1b4b', border: '#818cf8', text: '#eef2ff', accent: '#a5b4fc' },
  slate: { bg: '#1e293b', border: '#94a3b8', text: '#f8fafc', accent: '#cbd5e1' },
  stone: { bg: '#292524', border: '#a8a29e', text: '#fafaf9', accent: '#d6d3d1' },
  zinc: { bg: '#27272a', border: '#a1a1aa', text: '#fafafa', accent: '#e4e4e7' },
};

const DEFAULT_TONE: PlaceholderTone = {
  bg: '#1f2937',
  border: '#9ca3af',
  text: '#f9fafb',
  accent: '#d1d5db',
};

function getTone(colorGroup: string): PlaceholderTone {
  const key = colorGroup.toLowerCase();
  return (Object.hasOwn(TONE_BY_GROUP, key) ? TONE_BY_GROUP[key] : undefined) ?? DEFAULT_TONE;
}

function resolveLabel(slot: AssetSlotSpec, strings?: StringResolver, override?: string): string {
  if (override !== undefined) return override;
  if (strings) {
    return strings.getRaw(slot.slotId) ?? slot.placeholder.label;
  }
  return slot.placeholder.label;
}

function resolveDescription(
  slot: AssetSlotSpec,
  strings?: StringResolver,
  override?: string,
): string | undefined {
  if (override !== undefined) return override;
  const tpl = slot.placeholder.descriptionTemplate;
  if (!tpl) return undefined;
  return strings ? strings.formatRaw(tpl) : tpl;
}

function parsePipCount(symbol?: string): number | null {
  if (!symbol) return null;
  const parsed = Number.parseInt(symbol.trim(), 10);
  if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 6 && String(parsed) === symbol.trim()) {
    return parsed;
  }
  return null;
}

const PIP_LAYOUTS: Record<number, Array<[number, number]>> = {
  1: [[32, 32]],
  2: [[20, 20], [44, 44]],
  3: [[20, 20], [32, 32], [44, 44]],
  4: [[20, 20], [44, 20], [20, 44], [44, 44]],
  5: [[20, 20], [44, 20], [32, 32], [20, 44], [44, 44]],
  6: [[20, 18], [44, 18], [20, 32], [44, 32], [20, 46], [44, 46]],
};

export function DefaultPlaceholderCard({
  slot,
  strings,
  titleOverride,
  descriptionOverride,
  badge,
  className,
  'data-testid': dataTestId,
}: PlaceholderPrimitiveProps) {
  const tone = getTone(slot.placeholder.colorGroup);
  const label = resolveLabel(slot, strings, titleOverride);
  const description = resolveDescription(slot, strings, descriptionOverride);
  const symbol = slot.placeholder.symbol ?? slot.slotId;

  const containerStyle: CSSProperties = {
    aspectRatio: String(slot.aspectRatio),
    backgroundColor: tone.bg,
    border: `2px solid ${tone.border}`,
    borderRadius: '10px',
    color: tone.text,
    display: 'flex',
    flexDirection: 'column',
    justifyContent: 'space-between',
    padding: '8px',
    boxSizing: 'border-box',
    overflow: 'hidden',
  };

  return (
    <div
      className={className}
      style={containerStyle}
      data-testid={dataTestId}
      data-slot-id={slot.slotId}
      data-asset-type={slot.assetType}
      data-render-mode="placeholder"
      aria-label={label}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '4px' }}>
        <span style={{ fontSize: '12px', fontWeight: 700, lineHeight: 1.2 }}>{label}</span>
        {badge !== undefined ? (
          <span
            style={{
              fontSize: '11px',
              fontWeight: 700,
              padding: '1px 6px',
              borderRadius: '999px',
              backgroundColor: tone.border,
              color: tone.bg,
            }}
          >
            {badge}
          </span>
        ) : null}
      </div>
      <svg viewBox="0 0 120 64" style={{ width: '100%', height: 'auto', flexShrink: 0 }} aria-hidden="true">
        <rect x="6" y="4" width="108" height="56" rx="8" fill="none" stroke={tone.accent} strokeDasharray="4 3" />
        <text x="60" y="37" textAnchor="middle" fill={tone.text} fontSize="14" fontFamily="monospace" fontWeight="700">
          {symbol}
        </text>
      </svg>
      <div style={{ fontSize: '11px', color: tone.accent, lineHeight: 1.25 }}>
        {description ?? slot.slotId}
      </div>
    </div>
  );
}

export function DefaultPlaceholderToken({
  slot,
  strings,
  titleOverride,
  badge,
  className,
  'data-testid': dataTestId,
}: PlaceholderPrimitiveProps) {
  const tone = getTone(slot.placeholder.colorGroup);
  const label = resolveLabel(slot, strings, titleOverride);
  const symbol = badge !== undefined ? String(badge) : (slot.placeholder.symbol ?? slot.slotId);

  return (
    <svg
      viewBox="0 0 64 64"
      className={className}
      role="img"
      aria-label={label}
      data-testid={dataTestId}
      data-slot-id={slot.slotId}
      data-asset-type={slot.assetType}
      data-render-mode="placeholder"
    >
      <circle cx="32" cy="32" r="28" fill={tone.bg} stroke={tone.border} strokeWidth="4" />
      <circle cx="32" cy="32" r="22" fill="none" stroke={tone.accent} strokeWidth="1.5" strokeDasharray="3 2" />
      <text x="32" y="36" textAnchor="middle" fill={tone.text} fontSize="14" fontFamily="monospace" fontWeight="700">
        {symbol}
      </text>
    </svg>
  );
}

export function DefaultPlaceholderIcon({
  slot,
  strings,
  titleOverride,
  className,
  'data-testid': dataTestId,
}: PlaceholderPrimitiveProps) {
  const tone = getTone(slot.placeholder.colorGroup);
  const label = resolveLabel(slot, strings, titleOverride);
  const glyph = (slot.placeholder.symbol ?? slot.slotId).slice(0, 4);

  return (
    <svg
      viewBox="0 0 32 32"
      className={className}
      role="img"
      aria-label={label}
      data-testid={dataTestId}
      data-slot-id={slot.slotId}
      data-asset-type={slot.assetType}
      data-render-mode="placeholder"
    >
      <polygon points="16,2 30,16 16,30 2,16" fill={tone.bg} stroke={tone.border} strokeWidth="2.5" />
      <text x="16" y="19" textAnchor="middle" fill={tone.text} fontSize="8.5" fontFamily="monospace" fontWeight="700">
        {glyph}
      </text>
    </svg>
  );
}

export function DefaultPlaceholderDiceFace({
  slot,
  strings,
  titleOverride,
  className,
  'data-testid': dataTestId,
}: PlaceholderPrimitiveProps) {
  const tone = getTone(slot.placeholder.colorGroup);
  const label = resolveLabel(slot, strings, titleOverride);
  const pipCount = parsePipCount(slot.placeholder.symbol);
  const pips = pipCount ? PIP_LAYOUTS[pipCount] : undefined;

  return (
    <svg
      viewBox="0 0 64 64"
      className={className}
      role="img"
      aria-label={label}
      data-testid={dataTestId}
      data-slot-id={slot.slotId}
      data-asset-type={slot.assetType}
      data-render-mode="placeholder"
    >
      <rect x="4" y="4" width="56" height="56" rx="10" fill={tone.bg} stroke={tone.border} strokeWidth="3.5" />
      {pips ? (
        pips.map(([cx, cy], idx) => <circle key={idx} cx={cx} cy={cy} r="4.5" fill={tone.text} />)
      ) : (
        <text x="32" y="37" textAnchor="middle" fill={tone.text} fontSize="14" fontFamily="monospace" fontWeight="700">
          {slot.placeholder.symbol ?? slot.slotId}
        </text>
      )}
    </svg>
  );
}
