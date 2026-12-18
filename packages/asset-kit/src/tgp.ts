import { unzipSync, zipSync } from 'fflate';
import { z } from 'zod';
import {
  TgpManifestSchema,
  getMimeTypeFromPath,
  isValidSlotId,
  type CropMeta,
  type GameSlotsManifest,
  type RenderMode,
  type TgpAssetMimeType,
  type TgpManifest,
  type TgpSlotMapping,
} from './schema.js';

export type TgpValidationErrorCode =
  | 'INVALID_ZIP'
  | 'MANIFEST_INVALID'
  | 'GAME_ID_MISMATCH'
  | 'SCHEMA_MISMATCH'
  | 'CHECKSUM_MISMATCH'
  | 'MISSING_IMAGE'
  | 'ZERO_SLOTS_MATCHED';

export interface TgpMatchSummary {
  totalDeclaredSlots: number;
  packSlotCount: number;
  matchedSlotIds: string[];
  missingSlotIds: string[];
  ignoredSlotIds: string[];
}

export class TgpValidationError extends Error {
  readonly code: TgpValidationErrorCode;

  constructor(code: TgpValidationErrorCode, detail: string) {
    super(`${code}: ${detail}`);
    this.name = 'TgpValidationError';
    this.code = code;
  }
}

export interface TgpSlotAsset {
  slotId: string;
  path: string;
  mimeType: TgpAssetMimeType;
  bytes: Uint8Array;
  sha256: string;
  renderMode?: RenderMode;
  cropMeta?: CropMeta;
}

export type TgpImageAsset = TgpSlotAsset;

export interface TgpPackData {
  manifest: TgpManifest;
  strings: Record<string, string>;
  images: Record<string, TgpSlotAsset>;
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
    mimeType: TgpAssetMimeType;
    bytes: Uint8Array;
    renderMode?: RenderMode;
    cropMeta?: CropMeta;
  }>;
}

const StringsJsonSchema = z.record(z.string(), z.string());
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });
const GLB_MAGIC_LE = 0x46546c67;
const GLB_VERSION = 2;
const GLB_JSON_CHUNK_TYPE_LE = 0x4e4f534a;

function defaultPathForEntry(slotId: string, mimeType: TgpAssetMimeType): string {
  switch (mimeType) {
    case 'image/png':
      return `images/${slotId}.png`;
    case 'image/webp':
      return `images/${slotId}.webp`;
    case 'image/svg+xml':
      return `images/${slotId}.svg`;
    case 'model/gltf-binary':
      return `models/${slotId}.glb`;
    case 'model/gltf+json':
      return `models/${slotId}.gltf`;
    case 'image/vnd.radiance':
      return `env/${slotId}.hdr`;
    case 'image/x-exr':
      return `env/${slotId}.exr`;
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
  const images: Record<string, TgpSlotAsset> = {};

  for (const entry of input.entries) {
    if (!isValidSlotId(entry.slotId)) {
      throw new TgpValidationError('MANIFEST_INVALID', `Invalid slotId "${entry.slotId}"`);
    }
    const path = entry.path ?? defaultPathForEntry(entry.slotId, entry.mimeType);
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
        `Missing asset bytes in pack.images for slot "${slotId}"`,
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

function validateEmbeddedResourceArray(
  collection: unknown,
  fieldLabel: string,
  pathLabel: string,
): void {
  if (collection === undefined) return;
  if (!Array.isArray(collection)) {
    throw new TgpValidationError(
      'MANIFEST_INVALID',
      `glTF "${pathLabel}" has non-array "${fieldLabel}" field`,
    );
  }
  for (let i = 0; i < collection.length; i += 1) {
    const item = collection[i];
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      throw new TgpValidationError(
        'MANIFEST_INVALID',
        `glTF "${pathLabel}" has invalid entry at ${fieldLabel}[${i}]`,
      );
    }
    if (Object.hasOwn(item, 'uri')) {
      const uri = (item as Record<string, unknown>).uri;
      if (uri !== undefined && (typeof uri !== 'string' || !uri.startsWith('data:'))) {
        throw new TgpValidationError(
          'MANIFEST_INVALID',
          `glTF "${pathLabel}" must be self-contained (external URI rejected at ${fieldLabel}[${i}].uri)`,
        );
      }
    }
  }
}

function assertValidGltfJson(bytes: Uint8Array, pathLabel: string): void {
  const parsed = decodeUtf8Json(bytes, pathLabel);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new TgpValidationError('MANIFEST_INVALID', `glTF "${pathLabel}" root must be a JSON object`);
  }
  const doc = parsed as Record<string, unknown>;
  validateEmbeddedResourceArray(doc.buffers, 'buffers', pathLabel);
  validateEmbeddedResourceArray(doc.images, 'images', pathLabel);
}

function assertValidGlbBinary(bytes: Uint8Array, pathLabel: string): void {
  if (bytes.byteLength < 20) {
    throw new TgpValidationError(
      'MANIFEST_INVALID',
      `GLB "${pathLabel}" is truncated (< 20 bytes header + chunk 0 header)`,
    );
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== GLB_MAGIC_LE) {
    throw new TgpValidationError('MANIFEST_INVALID', `GLB "${pathLabel}" has invalid header magic`);
  }
  const version = view.getUint32(4, true);
  if (version !== GLB_VERSION) {
    throw new TgpValidationError(
      'MANIFEST_INVALID',
      `GLB "${pathLabel}" has unsupported version ${version} (expected 2)`,
    );
  }
  const totalLength = view.getUint32(8, true);
  if (totalLength !== bytes.byteLength) {
    throw new TgpValidationError(
      'MANIFEST_INVALID',
      `GLB "${pathLabel}" header length ${totalLength} does not match byteLength ${bytes.byteLength}`,
    );
  }
  const chunkLength = view.getUint32(12, true);
  const chunkType = view.getUint32(16, true);
  if (chunkType !== GLB_JSON_CHUNK_TYPE_LE) {
    throw new TgpValidationError(
      'MANIFEST_INVALID',
      `GLB "${pathLabel}" Chunk 0 must be JSON`,
    );
  }
  if (chunkLength === 0 || chunkLength > bytes.byteLength - 20) {
    throw new TgpValidationError(
      'MANIFEST_INVALID',
      `GLB "${pathLabel}" Chunk 0 length ${chunkLength} exceeds buffer bounds`,
    );
  }
  assertValidGltfJson(bytes.subarray(20, 20 + chunkLength), pathLabel);
}

function assertValidSlotAssetContent(
  bytes: Uint8Array,
  mimeType: TgpAssetMimeType,
  pathLabel: string,
): void {
  if (mimeType === 'model/gltf+json') {
    assertValidGltfJson(bytes, pathLabel);
    return;
  }
  if (mimeType === 'model/gltf-binary') {
    assertValidGlbBinary(bytes, pathLabel);
  }
}

/**
 * Decodes and verifies a .tgp ZIP archive against expected gameId, optional schemaVersion,
 * SHA-256 digests, and self-contained 3D asset integrity.
 */
export async function decodeAndVerifyTgpPack(
  bytes: Uint8Array,
  expectedGameId: string,
  expectedSchemaVersion?: number,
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

  if (expectedSchemaVersion !== undefined && manifest.schemaVersion !== expectedSchemaVersion) {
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

  const images: Record<string, TgpSlotAsset> = {};
  for (const [slotId, mapping] of Object.entries(manifest.slotMappings)) {
    const assetBytes = Object.hasOwn(files, mapping.path) ? files[mapping.path] : undefined;
    if (!assetBytes) {
      throw new TgpValidationError(
        'MISSING_IMAGE',
        `Missing asset at "${mapping.path}" for slot "${slotId}"`,
      );
    }

    const actualSha256 = await computeSha256Hex(assetBytes);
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
        `Unsupported asset format at "${mapping.path}"`,
      );
    }

    assertValidSlotAssetContent(assetBytes, mimeType, mapping.path);

    images[slotId] = {
      slotId,
      path: mapping.path,
      mimeType,
      bytes: assetBytes,
      sha256: actualSha256,
      ...(mapping.renderMode ? { renderMode: mapping.renderMode } : {}),
      ...(mapping.cropMeta ? { cropMeta: mapping.cropMeta } : {}),
    };
  }

  return { manifest, strings, images };
}

/**
 * Evaluates slot coverage of a verified .tgp pack against a game's declared slots.json manifest.
 */
export function evaluatePackSlotMatch(
  pack: TgpPackData,
  slots: GameSlotsManifest,
): TgpMatchSummary {
  const declaredIds = slots.slots.map((slot) => slot.slotId);
  const declaredSet = new Set(declaredIds);
  const packSlotIds = Object.keys(pack.manifest.slotMappings);
  const packSlotSet = new Set(packSlotIds);

  const matchedSlotIds = packSlotIds.filter((slotId) => declaredSet.has(slotId));
  const ignoredSlotIds = packSlotIds.filter((slotId) => !declaredSet.has(slotId));
  const missingSlotIds = declaredIds.filter((slotId) => !packSlotSet.has(slotId));

  return {
    totalDeclaredSlots: declaredIds.length,
    packSlotCount: packSlotIds.length,
    matchedSlotIds,
    missingSlotIds,
    ignoredSlotIds,
  };
}

/**
 * Verifies a decoded .tgp pack matches at least one declared game slot whenever the pack
 * carries slot assets (text-only override packs with 0 slot assets remain valid).
 */
export function assertPackSlotsMatch(
  pack: TgpPackData,
  slots: GameSlotsManifest,
): TgpMatchSummary {
  const summary = evaluatePackSlotMatch(pack, slots);
  if (summary.packSlotCount > 0 && summary.matchedSlotIds.length === 0) {
    throw new TgpValidationError(
      'ZERO_SLOTS_MATCHED',
      `Pack "${pack.manifest.packId}" contains ${summary.packSlotCount} slot(s), but 0 matched game "${slots.gameId}" declared slots`,
    );
  }
  return summary;
}
