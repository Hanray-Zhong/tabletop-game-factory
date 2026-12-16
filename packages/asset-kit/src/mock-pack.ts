import {
  validateSlotsManifest,
  type AssetSlotSpec,
  type GameSlotsManifest,
  type RenderMode,
} from './schema.js';
import { escapePlainText } from './strings.js';
import { createTgpPackData, encodeTgpPack } from './tgp.js';

export interface MockPackBundle {
  artworkOnly: Uint8Array;
  fullCard: Uint8Array;
  partial50: Uint8Array;
}

const COLOR_PALETTE: Record<string, { bg: string; accent: string; fg: string }> = {
  crimson: { bg: '#3b1219', accent: '#e11d48', fg: '#ffe4e6' },
  sky: { bg: '#0c2340', accent: '#0284c7', fg: '#e0f2fe' },
  amber: { bg: '#3b2408', accent: '#d97706', fg: '#fef3c7' },
  emerald: { bg: '#0a2e22', accent: '#059669', fg: '#d1fae5' },
  indigo: { bg: '#1e1b4b', accent: '#4f46e5', fg: '#e0e7ff' },
  slate: { bg: '#1e293b', accent: '#64748b', fg: '#f1f5f9' },
  stone: { bg: '#292524', accent: '#78716c', fg: '#f5f5f4' },
  zinc: { bg: '#27272a', accent: '#a1a1aa', fg: '#fafafa' },
};

const FALLBACK_COLORS = [
  { bg: '#1e293b', accent: '#38bdf8', fg: '#f8fafc' },
  { bg: '#2b1c34', accent: '#c084fc', fg: '#faf5ff' },
  { bg: '#1c2f24', accent: '#34d399', fg: '#ecfdf5' },
];

const textEncoder = new TextEncoder();

function resolvePalette(colorGroup: string): { bg: string; accent: string; fg: string } {
  const key = colorGroup.toLowerCase();
  const direct = Object.hasOwn(COLOR_PALETTE, key) ? COLOR_PALETTE[key] : undefined;
  if (direct) return direct;
  let hash = 0;
  for (let i = 0; i < colorGroup.length; i += 1) {
    hash = (hash * 31 + colorGroup.charCodeAt(i)) >>> 0;
  }
  return FALLBACK_COLORS[hash % FALLBACK_COLORS.length]!;
}

function renderMockSvg(slot: AssetSlotSpec, modeLabel: string): Uint8Array {
  const width = 240;
  const height = Math.max(60, Math.round(width / slot.aspectRatio));
  const palette = resolvePalette(slot.placeholder.colorGroup);
  const slotIdText = escapePlainText(slot.slotId);
  const typeText = escapePlainText(slot.assetType);
  const symbolText = escapePlainText(slot.placeholder.symbol ?? slot.slotId);
  const modeText = escapePlainText(modeLabel);
  const centerY = Math.round(height / 2);

  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">`,
    `<rect width="${width}" height="${height}" rx="12" fill="${palette.bg}" stroke="${palette.accent}" stroke-width="6"/>`,
    `<circle cx="${Math.round(width / 2)}" cy="${centerY}" r="${Math.max(16, Math.round(Math.min(width, height) * 0.22))}" fill="${palette.accent}" fill-opacity="0.28" stroke="${palette.accent}" stroke-width="2"/>`,
    `<text x="${Math.round(width / 2)}" y="${Math.max(22, Math.round(height * 0.22))}" text-anchor="middle" font-family="monospace" font-size="14" font-weight="bold" fill="${palette.fg}">${slotIdText}</text>`,
    `<text x="${Math.round(width / 2)}" y="${centerY + 6}" text-anchor="middle" font-family="sans-serif" font-size="18" font-weight="bold" fill="${palette.fg}">${symbolText}</text>`,
    `<text x="${Math.round(width / 2)}" y="${Math.min(height - 12, Math.round(height * 0.85))}" text-anchor="middle" font-family="monospace" font-size="11" fill="${palette.fg}" opacity="0.85">${typeText} · ${modeText}</text>`,
    `</svg>`,
  ].join('');

  return textEncoder.encode(svg);
}

function buildMockStrings(
  defaultStrings: Record<string, string>,
  keepKeys?: Set<string>,
): Record<string, string> {
  const overrides: Record<string, string> = {};
  for (const [key, value] of Object.entries(defaultStrings)) {
    if (keepKeys && !keepKeys.has(key)) continue;
    overrides[key] = `[MOCK] ${value}`;
  }
  return overrides;
}

function selectPartial50Slots(slots: AssetSlotSpec[]): AssetSlotSpec[] {
  if (slots.length === 0) return [];

  const forcedOmitIds = new Set<string>();
  const lastDice = [...slots].reverse().find((slot) => slot.assetType === 'dice-face');
  if (lastDice) forcedOmitIds.add(lastDice.slotId);

  const lastIcon = [...slots].reverse().find((slot) => slot.assetType === 'icon');
  if (lastIcon) forcedOmitIds.add(lastIcon.slotId);

  const eligible = slots.filter((slot) => !forcedOmitIds.has(slot.slotId));
  const targetCount = Math.min(eligible.length, Math.floor(slots.length / 2));
  if (targetCount === 0) {
    return eligible.length > 0 && slots.length === 1 ? [eligible[0]!] : [];
  }

  const perTypeSeen = new Map<string, number>();
  const selectedIds = new Set<string>();
  const selected: AssetSlotSpec[] = [];

  for (const slot of eligible) {
    const count = perTypeSeen.get(slot.assetType) ?? 0;
    perTypeSeen.set(slot.assetType, count + 1);
    if (count % 2 === 0) {
      selectedIds.add(slot.slotId);
      selected.push(slot);
    }
  }

  if (selected.length > targetCount) {
    return selected.slice(0, targetCount);
  }

  if (selected.length < targetCount) {
    for (const slot of eligible) {
      if (selected.length >= targetCount) break;
      if (!selectedIds.has(slot.slotId)) {
        selectedIds.add(slot.slotId);
        selected.push(slot);
      }
    }
  }

  return selected;
}

function pickModeForSlot(slot: AssetSlotSpec, preferred: RenderMode): RenderMode {
  if (slot.allowedRenderModes.includes(preferred)) {
    return preferred;
  }
  return slot.allowedRenderModes[0] ?? 'artwork-only';
}

async function buildEncodedPack(
  manifest: GameSlotsManifest,
  selectedSlots: AssetSlotSpec[],
  packIdSuffix: string,
  nameLabel: string,
  defaultRenderMode: RenderMode,
  strings: Record<string, string>,
): Promise<Uint8Array> {
  const packData = await createTgpPackData({
    packId: `mock-${manifest.gameId}-${packIdSuffix}`,
    gameId: manifest.gameId,
    schemaVersion: manifest.schemaVersion,
    name: `Mock ${nameLabel} (${manifest.gameId})`,
    version: '1.0.0',
    defaultRenderMode,
    strings,
    entries: selectedSlots.map((slot) => {
      const slotMode = pickModeForSlot(slot, defaultRenderMode);
      return {
        slotId: slot.slotId,
        path: `images/${slot.slotId}.svg`,
        mimeType: 'image/svg+xml',
        bytes: renderMockSvg(slot, slotMode),
        renderMode: slotMode,
      };
    }),
  });
  return encodeTgpPack(packData);
}

/**
 * Generates three zero-copyright synthetic .tgp packs (artworkOnly, fullCard, partial50)
 * using programmatic SVGs and valid SHA-256 digests.
 */
export async function generateMockPacks(rawSlots: GameSlotsManifest): Promise<MockPackBundle> {
  const slots = validateSlotsManifest(rawSlots);
  const fullStrings = buildMockStrings(slots.defaultStrings);

  const partialSlots = selectPartial50Slots(slots.slots);
  const partialStringKeys = new Set<string>(
    Object.keys(slots.defaultStrings).filter((_k, idx) => idx % 2 === 0),
  );
  const partialStrings = buildMockStrings(slots.defaultStrings, partialStringKeys);

  const [artworkOnly, fullCard, partial50] = await Promise.all([
    buildEncodedPack(slots, slots.slots, 'artwork-only', 'Artwork-Only', 'artwork-only', fullStrings),
    buildEncodedPack(slots, slots.slots, 'full-card', 'Full-Card', 'full-card', fullStrings),
    buildEncodedPack(slots, partialSlots, 'partial-50', 'Partial-50', 'artwork-only', partialStrings),
  ]);

  return { artworkOnly, fullCard, partial50 };
}
