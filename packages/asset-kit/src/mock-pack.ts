import {
  validateSlotsManifest,
  type AssetSlotSpec,
  type GameSlotsManifest,
  type RenderMode,
  type TgpAssetMimeType,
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
const MINIMAL_GLTF_JSON = textEncoder.encode('{"asset":{"version":"2.0"}}');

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

function parseHexRgb(hex: string): [number, number, number] {
  const clean = hex.startsWith('#') ? hex.slice(1) : hex;
  if (clean.length !== 6) return [56, 189, 248];
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  return [
    Number.isFinite(r) ? r : 56,
    Number.isFinite(g) ? g : 189,
    Number.isFinite(b) ? b : 248,
  ];
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc ^= bytes[i]!;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 1) !== 0 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function adler32(bytes: Uint8Array): number {
  let s1 = 1;
  let s2 = 0;
  for (let i = 0; i < bytes.length; i += 1) {
    s1 = (s1 + bytes[i]!) % 65521;
    s2 = (s2 + s1) % 65521;
  }
  return ((s2 << 16) | s1) >>> 0;
}

function encodePngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i += 1) {
    out[4 + i] = type.charCodeAt(i);
  }
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false);
  return out;
}

function renderMinimal1x1Png(slot: AssetSlotSpec): Uint8Array {
  const palette = resolvePalette(slot.placeholder.colorGroup);
  const [r, g, b] = parseHexRgb(palette.accent);
  const scanline = new Uint8Array([0x00, r, g, b]);
  const zlib = new Uint8Array(15);
  zlib.set([0x78, 0x01, 0x01, 0x04, 0x00, 0xfb, 0xff], 0);
  zlib.set(scanline, 7);
  new DataView(zlib.buffer).setUint32(11, adler32(scanline), false);

  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, 1, false);
  ihdrView.setUint32(4, 1, false);
  ihdr[8] = 8;
  ihdr[9] = 2; // RGB

  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const cIhdr = encodePngChunk('IHDR', ihdr);
  const cIdat = encodePngChunk('IDAT', zlib);
  const cIend = encodePngChunk('IEND', new Uint8Array(0));

  const png = new Uint8Array(sig.length + cIhdr.length + cIdat.length + cIend.length);
  let offset = 0;
  for (const part of [sig, cIhdr, cIdat, cIend]) {
    png.set(part, offset);
    offset += part.length;
  }
  return png;
}

function renderMinimalGlb(): Uint8Array {
  const paddedLen = Math.ceil(MINIMAL_GLTF_JSON.byteLength / 4) * 4;
  const totalLen = 12 + 8 + paddedLen;
  const glb = new Uint8Array(totalLen);
  const view = new DataView(glb.buffer);
  view.setUint32(0, 0x46546c67, true); // 'glTF'
  view.setUint32(4, 2, true);
  view.setUint32(8, totalLen, true);
  view.setUint32(12, paddedLen, true);
  view.setUint32(16, 0x4e4f534a, true); // 'JSON'
  glb.set(MINIMAL_GLTF_JSON, 20);
  for (let i = MINIMAL_GLTF_JSON.byteLength; i < paddedLen; i += 1) {
    glb[20 + i] = 0x20;
  }
  return glb;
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

function buildMockEntry(
  slot: AssetSlotSpec,
  slotMode: RenderMode,
): {
  slotId: string;
  path: string;
  mimeType: TgpAssetMimeType;
  bytes: Uint8Array;
  renderMode: RenderMode;
} {
  if (slot.assetType === 'model-3d') {
    return {
      slotId: slot.slotId,
      path: `models/${slot.slotId}.glb`,
      mimeType: 'model/gltf-binary',
      bytes: renderMinimalGlb(),
      renderMode: slotMode,
    };
  }
  if (slot.assetType === 'material-texture') {
    return {
      slotId: slot.slotId,
      path: `textures/${slot.slotId}.png`,
      mimeType: 'image/png',
      bytes: renderMinimal1x1Png(slot),
      renderMode: slotMode,
    };
  }
  if (slot.assetType === 'hdri-env') {
    return {
      slotId: slot.slotId,
      path: `env/${slot.slotId}.png`,
      mimeType: 'image/png',
      bytes: renderMinimal1x1Png(slot),
      renderMode: slotMode,
    };
  }
  return {
    slotId: slot.slotId,
    path: `images/${slot.slotId}.svg`,
    mimeType: 'image/svg+xml',
    bytes: renderMockSvg(slot, slotMode),
    renderMode: slotMode,
  };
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
    entries: selectedSlots.map((slot) => buildMockEntry(slot, pickModeForSlot(slot, defaultRenderMode))),
  });
  return encodeTgpPack(packData);
}

/**
 * Generates three zero-copyright synthetic .tgp packs (artworkOnly, fullCard, partial50)
 * using programmatic SVGs for 2D slots, valid binary GLB for 3D models, and PNG bytes for
 * material-texture / hdri-env slots with verified SHA-256 digests.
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
