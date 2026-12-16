import type {
  AssetSlotSpec,
  CropMeta,
  GameSlotsManifest,
  RenderMode,
  TgpAssetMimeType,
} from './schema.js';
import { TgpValidationError, type TgpPackData, type TgpSlotAsset } from './tgp.js';

export type ResolvedAsset =
  | {
      mode: 'placeholder';
      slot: AssetSlotSpec;
    }
  | {
      mode: 'pack';
      renderMode: RenderMode;
      objectUrl: string;
      mimeType: TgpAssetMimeType;
      bytes: Uint8Array;
      slot: AssetSlotSpec;
      cropMeta?: CropMeta;
    };

export interface ActivePackMeta {
  packId: string;
  renderMode: RenderMode;
}

export interface AssetResolver {
  resolve(slotId: string): ResolvedAsset;
  getActivePackMeta(): ActivePackMeta | null;
  dispose(): void;
}

interface CachedSlotPayload {
  objectUrl: string;
  bytes: Uint8Array<ArrayBuffer>;
}

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof globalThis.btoa === 'function') {
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return globalThis.btoa(binary);
  }
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i] ?? 0;
    const b1 = bytes[i + 1];
    const b2 = bytes[i + 2];
    const triple = (b0 << 16) | ((b1 ?? 0) << 8) | (b2 ?? 0);
    out += BASE64_ALPHABET[(triple >> 18) & 0x3f];
    out += BASE64_ALPHABET[(triple >> 12) & 0x3f];
    out += b1 === undefined ? '=' : BASE64_ALPHABET[(triple >> 6) & 0x3f];
    out += b2 === undefined ? '=' : BASE64_ALPHABET[triple & 0x3f];
  }
  return out;
}

function copyBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength));
  copy.set(bytes);
  return copy;
}

function createAssetUrl(
  bytes: Uint8Array<ArrayBuffer>,
  mimeType: TgpAssetMimeType,
  createdBlobUrls: string[],
): string {
  if (
    typeof Blob !== 'undefined' &&
    typeof URL !== 'undefined' &&
    typeof URL.createObjectURL === 'function'
  ) {
    const blob = new Blob([bytes], { type: mimeType });
    const objectUrl = URL.createObjectURL(blob);
    createdBlobUrls.push(objectUrl);
    return objectUrl;
  }
  return `data:${mimeType};base64,${bytesToBase64(bytes)}`;
}

function buildCachedPayload(asset: TgpSlotAsset, createdBlobUrls: string[]): CachedSlotPayload {
  const bytes = copyBytes(asset.bytes);
  const objectUrl = createAssetUrl(bytes, asset.mimeType, createdBlobUrls);
  return { objectUrl, bytes };
}

function resolveEffectiveRenderMode(
  slot: AssetSlotSpec,
  mappingMode: RenderMode | undefined,
  defaultMode: RenderMode,
): RenderMode {
  const preferred = mappingMode ?? defaultMode;
  if (slot.allowedRenderModes.includes(preferred)) {
    return preferred;
  }
  return slot.allowedRenderModes[0] ?? 'artwork-only';
}

/**
 * Resolves game slots against an optional active .tgp pack, falling back to placeholders
 * when a pack is absent or omits specific slots, and revoking Blob URLs on dispose().
 */
export function createAssetResolver(
  slots: GameSlotsManifest,
  activePack: TgpPackData | null,
): AssetResolver {
  if (activePack && activePack.manifest.gameId !== slots.gameId) {
    throw new TgpValidationError(
      'GAME_ID_MISMATCH',
      `Active pack gameId "${activePack.manifest.gameId}" does not match slots "${slots.gameId}"`,
    );
  }

  const slotMap = new Map<string, AssetSlotSpec>(
    slots.slots.map((slot) => [slot.slotId, slot]),
  );
  const payloadCache = new Map<string, CachedSlotPayload>();
  const createdBlobUrls: string[] = [];

  const resolve = (slotId: string): ResolvedAsset => {
    const slot = slotMap.get(slotId);
    if (!slot) {
      throw new Error(`Unknown asset slot "${slotId}" for game "${slots.gameId}"`);
    }

    if (!activePack) {
      return { mode: 'placeholder', slot };
    }

    const asset = Object.hasOwn(activePack.images, slotId) ? activePack.images[slotId] : undefined;
    const mapping = Object.hasOwn(activePack.manifest.slotMappings, slotId)
      ? activePack.manifest.slotMappings[slotId]
      : undefined;
    if (!asset || !mapping) {
      return { mode: 'placeholder', slot };
    }

    let cached = payloadCache.get(slotId);
    if (!cached) {
      cached = buildCachedPayload(asset, createdBlobUrls);
      payloadCache.set(slotId, cached);
    }

    const renderMode = resolveEffectiveRenderMode(
      slot,
      mapping.renderMode ?? asset.renderMode,
      activePack.manifest.defaultRenderMode,
    );

    const cropMeta = mapping.cropMeta ?? asset.cropMeta;
    return {
      mode: 'pack',
      renderMode,
      objectUrl: cached.objectUrl,
      mimeType: asset.mimeType,
      bytes: cached.bytes,
      slot,
      ...(cropMeta ? { cropMeta } : {}),
    };
  };

  const getActivePackMeta = (): ActivePackMeta | null => {
    if (!activePack) return null;
    return {
      packId: activePack.manifest.packId,
      renderMode: activePack.manifest.defaultRenderMode,
    };
  };

  const dispose = (): void => {
    if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      for (const url of createdBlobUrls) {
        URL.revokeObjectURL(url);
      }
    }
    createdBlobUrls.length = 0;
    payloadCache.clear();
  };

  return {
    resolve,
    getActivePackMeta,
    dispose,
  };
}
