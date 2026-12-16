import { unzipSync, zipSync } from 'fflate';
import { z } from 'zod';
import {
  TgpManifestSchema,
  getMimeTypeFromPath,
  isValidSlotId,
  type CropMeta,
  type RenderMode,
  type TgpImageMimeType,
  type TgpManifest,
  type TgpSlotMapping,
} from './schema.js';

export type TgpValidationErrorCode =
  | 'INVALID_ZIP'
  | 'MANIFEST_INVALID'
  | 'GAME_ID_MISMATCH'
  | 'SCHEMA_MISMATCH'
  | 'CHECKSUM_MISMATCH'
  | 'MISSING_IMAGE';

export class TgpValidationError extends Error {
  readonly code: TgpValidationErrorCode;

  constructor(code: TgpValidationErrorCode, detail: string) {
    super(`${code}: ${detail}`);
    this.name = 'TgpValidationError';
    this.code = code;
  }
}

export interface TgpImageAsset {
  slotId: string;
  path: string;
  mimeType: TgpImageMimeType;
  bytes: Uint8Array;
  sha256: string;
  renderMode?: RenderMode;
  cropMeta?: CropMeta;
}

export interface TgpPackData {
  manifest: TgpManifest;
  strings: Record<string, string>;
  images: Record<string, TgpImageAsset>;
}

export interface CreateTgpPackInput {
  packId: string;
  gameId: string;
  schemaVersion: number;
  name: string;
  version: string;
  defaultRenderMode: RenderMode;
  strings?: Record<string, string>;
  entries: Array<{
    slotId: string;
    path?: string;
    mimeType: TgpImageMimeType;
    bytes: Uint8Array;
    renderMode?: RenderMode;
    cropMeta?: CropMeta;
  }>;
}

const StringsJsonSchema = z.record(z.string(), z.string());
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });

function extensionForMimeType(mimeType: TgpImageMimeType): string {
  switch (mimeType) {
    case 'image/png':
      return 'png';
    case 'image/webp':
      return 'webp';
    case 'image/svg+xml':
      return 'svg';
  }
}

/**
 * Computes lowercase 64-char SHA-256 hex digest using standard Web Crypto API.
 */
export async function computeSha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', copy);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Builds a complete TgpPackData object with verified SHA-256 checksums for every slot entry.
 */
export async function createTgpPackData(input: CreateTgpPackInput): Promise<TgpPackData> {
  const slotMappings: Record<string, TgpSlotMapping> = {};
  const images: Record<string, TgpImageAsset> = {};

  for (const entry of input.entries) {
    if (!isValidSlotId(entry.slotId)) {
      throw new TgpValidationError('MANIFEST_INVALID', `Invalid slotId "${entry.slotId}"`);
    }
    const ext = extensionForMimeType(entry.mimeType);
    const path = entry.path ?? `images/${entry.slotId}.${ext}`;
    const sha256 = await computeSha256Hex(entry.bytes);
    const bytesCopy = new Uint8Array(entry.bytes.byteLength);
    bytesCopy.set(entry.bytes);

    slotMappings[entry.slotId] = {
      path,
      sha256,
      ...(entry.renderMode ? { renderMode: entry.renderMode } : {}),
      ...(entry.cropMeta ? { cropMeta: entry.cropMeta } : {}),
    };

    images[entry.slotId] = {
      slotId: entry.slotId,
      path,
      mimeType: entry.mimeType,
      bytes: bytesCopy,
      sha256,
      ...(entry.renderMode ? { renderMode: entry.renderMode } : {}),
      ...(entry.cropMeta ? { cropMeta: entry.cropMeta } : {}),
    };
  }

  const manifest = TgpManifestSchema.parse({
    packId: input.packId,
    gameId: input.gameId,
    schemaVersion: input.schemaVersion,
    name: input.name,
    version: input.version,
    defaultRenderMode: input.defaultRenderMode,
    slotMappings,
  });

  return {
    manifest,
    strings: { ...(input.strings ?? {}) },
    images,
  };
}

/**
 * Encodes a TgpPackData structure into a .tgp ZIP archive without mutating manifest hashes.
 */
export function encodeTgpPack(pack: TgpPackData): Uint8Array {
  const parsedManifest = TgpManifestSchema.safeParse(pack.manifest);
  if (!parsedManifest.success) {
    throw new TgpValidationError('MANIFEST_INVALID', parsedManifest.error.message);
  }

  const archiveFiles: Record<string, Uint8Array> = {
    'manifest.json': textEncoder.encode(JSON.stringify(pack.manifest, null, 2)),
  };

  if (pack.strings && Object.keys(pack.strings).length > 0) {
    archiveFiles['strings.json'] = textEncoder.encode(JSON.stringify(pack.strings, null, 2));
  }

  for (const [slotId, mapping] of Object.entries(pack.manifest.slotMappings)) {
    const asset = Object.hasOwn(pack.images, slotId) ? pack.images[slotId] : undefined;
    if (!asset) {
      throw new TgpValidationError(
        'MISSING_IMAGE',
        `Missing image bytes in pack.images for slot "${slotId}"`,
      );
    }
    archiveFiles[mapping.path] = asset.bytes;
  }

  return zipSync(archiveFiles, { level: 6 });
}

function decodeUtf8Json(bytes: Uint8Array, fileLabel: string): unknown {
  let rawText: string;
  try {
    rawText = textDecoder.decode(bytes);
  } catch {
    throw new TgpValidationError('MANIFEST_INVALID', `${fileLabel} is not valid UTF-8`);
  }

  try {
    return JSON.parse(rawText) as unknown;
  } catch {
    throw new TgpValidationError('MANIFEST_INVALID', `${fileLabel} contains invalid JSON`);
  }
}

/**
 * Decodes and verifies a .tgp ZIP archive against expected gameId, schemaVersion, and image SHA-256s.
 */
export async function decodeAndVerifyTgpPack(
  bytes: Uint8Array,
  expectedGameId: string,
  expectedSchemaVersion: number,
): Promise<TgpPackData> {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 22) {
    throw new TgpValidationError('INVALID_ZIP', 'Archive buffer is empty or truncated');
  }

  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes);
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'Unable to parse ZIP stream';
    throw new TgpValidationError('INVALID_ZIP', detail);
  }

  const manifestEntry = Object.hasOwn(files, 'manifest.json') ? files['manifest.json'] : undefined;
  if (!manifestEntry) {
    throw new TgpValidationError('MANIFEST_INVALID', 'manifest.json is missing from archive');
  }

  const parsedManifest = TgpManifestSchema.safeParse(decodeUtf8Json(manifestEntry, 'manifest.json'));
  if (!parsedManifest.success) {
    throw new TgpValidationError('MANIFEST_INVALID', parsedManifest.error.message);
  }

  const manifest = parsedManifest.data;
  if (manifest.gameId !== expectedGameId) {
    throw new TgpValidationError(
      'GAME_ID_MISMATCH',
      `Expected gameId "${expectedGameId}", got "${manifest.gameId}"`,
    );
  }

  if (manifest.schemaVersion !== expectedSchemaVersion) {
    throw new TgpValidationError(
      'SCHEMA_MISMATCH',
      `Expected schemaVersion ${expectedSchemaVersion}, got ${manifest.schemaVersion}`,
    );
  }

  let strings: Record<string, string> = {};
  const stringsEntry = Object.hasOwn(files, 'strings.json') ? files['strings.json'] : undefined;
  if (stringsEntry) {
    const parsedStrings = StringsJsonSchema.safeParse(decodeUtf8Json(stringsEntry, 'strings.json'));
    if (!parsedStrings.success) {
      throw new TgpValidationError('MANIFEST_INVALID', 'strings.json must map string keys to string values');
    }
    strings = parsedStrings.data;
  }

  const images: Record<string, TgpImageAsset> = {};
  for (const [slotId, mapping] of Object.entries(manifest.slotMappings)) {
    const imageBytes = Object.hasOwn(files, mapping.path) ? files[mapping.path] : undefined;
    if (!imageBytes) {
      throw new TgpValidationError(
        'MISSING_IMAGE',
        `Missing image at "${mapping.path}" for slot "${slotId}"`,
      );
    }

    const actualSha256 = await computeSha256Hex(imageBytes);
    if (actualSha256 !== mapping.sha256.toLowerCase()) {
      throw new TgpValidationError(
        'CHECKSUM_MISMATCH',
        `Checksum mismatch for slot "${slotId}" at "${mapping.path}"`,
      );
    }

    const mimeType = getMimeTypeFromPath(mapping.path);
    if (!mimeType) {
      throw new TgpValidationError(
        'MANIFEST_INVALID',
        `Unsupported image format at "${mapping.path}"`,
      );
    }

    images[slotId] = {
      slotId,
      path: mapping.path,
      mimeType,
      bytes: imageBytes,
      sha256: actualSha256,
      ...(mapping.renderMode ? { renderMode: mapping.renderMode } : {}),
      ...(mapping.cropMeta ? { cropMeta: mapping.cropMeta } : {}),
    };
  }

  return { manifest, strings, images };
}
