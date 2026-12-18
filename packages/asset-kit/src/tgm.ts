import { Unzip, UnzipInflate, UnzipPassThrough, zipSync } from 'fflate';
import type { GameRendererKind, PlaytestScenarioRef } from './host.js';
import { validateSlotsManifest, type GameSlotsManifest } from './schema.js';
import { computeSha256Hex } from './tgp.js';
import { scanRulesModuleSafety } from './tgm-safety.js';
import {
  PLATFORM_SDK_VERSION,
  TGM_MANIFEST_PATH,
  TgmManifestSchema,
  TgmPublicSummarySchema,
  TgmValidationError,
  isForbiddenTgmMediaPath,
  isSafeTgmFilePath,
  isSdkVersionCompatible,
  type TgmEntries,
  type TgmFileDigest,
  type TgmManifest,
  type TgmModProfile,
  type TgmPublicSummary,
} from './tgm-schema.js';

export { scanRulesModuleSafety };

export const DEFAULT_MAX_TGM_ARCHIVE_BYTES = 15 * 1024 * 1024;
export const DEFAULT_MAX_TGM_UNCOMPRESSED_BYTES = 32 * 1024 * 1024;
export const DEFAULT_MAX_TGM_ENTRIES = 128;

export interface TgmModData {
  manifest: TgmManifest;
  slots: GameSlotsManifest;
  publicSummary?: TgmPublicSummary;
  files: Record<string, Uint8Array>;
  archiveSha256: string;
}

export interface CreateTgmModInput {
  gameId: string;
  title: string;
  subtitle: string;
  playerRange: string;
  minPlayers: number;
  maxPlayers: number;
  rendererKind: GameRendererKind;
  version: string;
  sdkVersion?: string;
  profile: TgmModProfile;
  playtestScenarios?: readonly PlaytestScenarioRef[];
  entries: TgmEntries;
  files: Record<string, Uint8Array | string>;
}

export interface DecodeTgmOptions {
  expectedSdkVersion?: string;
  maxArchiveBytes?: number;
  maxTotalUncompressedBytes?: number;
  maxEntries?: number;
}

function toUint8Array(value: Uint8Array | string): Uint8Array {
  return typeof value === 'string' ? new TextEncoder().encode(value) : value;
}

function decodeUtf8Strict(bytes: Uint8Array, label: string): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new TgmValidationError('MANIFEST_INVALID', `${label} is not valid UTF-8 text`);
  }
}

function isSafeRawZipEntryName(name: string): boolean {
  if (!name || name.startsWith('/') || name.includes('\\') || name.includes('\0')) {
    return false;
  }
  const segments = name.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') {
      return false;
    }
  }
  return true;
}

// 256B compressed slices cap single-step deflate expansion (<= 256 * 1032 ~= 264 KB) even on forged-header ZIP bombs.
const ZIP_STREAM_CHUNK_BYTES = 256;

/**
 * Streaming chunked ZIP decoder enforcing ZIP magic, entry-count, path traversal, forbidden media,
 * and real-time cumulative decompressed byte limits BEFORE allocating unbounded buffers (ZIP bomb protection).
 */
function unzipTgmSafely(
  bytes: Uint8Array,
  maxEntries: number,
  maxTotalUncompressedBytes: number,
): Record<string, Uint8Array> {
  if (bytes.byteLength < 22 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    throw new TgmValidationError('INVALID_ZIP', 'Archive is not a valid ZIP file');
  }

  const extracted: Record<string, Uint8Array> = {};
  let entryCount = 0;
  let totalUncompressed = 0;
  let fatalError: TgmValidationError | null = null;

  const unzipper = new Unzip((file) => {
    if (fatalError) return;
    if (file.name.endsWith('/')) return;

    entryCount += 1;
    if (entryCount > maxEntries) {
      fatalError = new TgmValidationError(
        'INVALID_ZIP',
        `Archive contains too many entries (>${maxEntries})`,
      );
      return;
    }
    if (!isSafeRawZipEntryName(file.name)) {
      fatalError = new TgmValidationError('PATH_TRAVERSAL', `Unsafe ZIP entry path "${file.name}"`);
      return;
    }
    if (file.name !== TGM_MANIFEST_PATH && isForbiddenTgmMediaPath(file.name)) {
      fatalError = new TgmValidationError(
        'FORBIDDEN_MEDIA_FILE',
        `Forbidden media file "${file.name}" found in .tgm archive`,
      );
      return;
    }
    if (
      typeof file.originalSize === 'number' &&
      file.originalSize > maxTotalUncompressedBytes
    ) {
      fatalError = new TgmValidationError(
        'INVALID_ZIP',
        `Declared entry size for "${file.name}" exceeds uncompressed limit (${maxTotalUncompressedBytes} bytes)`,
      );
      return;
    }
    if (Object.hasOwn(extracted, file.name)) {
      fatalError = new TgmValidationError('INVALID_ZIP', `Duplicate ZIP entry "${file.name}"`);
      return;
    }

    const chunks: Uint8Array[] = [];
    let fileBytes = 0;

    file.ondata = (err, chunk, final) => {
      if (fatalError) return;
      if (err) {
        fatalError = new TgmValidationError(
          'INVALID_ZIP',
          `Failed to decompress "${file.name}": ${err.message}`,
        );
        return;
      }
      if (chunk.byteLength > 0) {
        totalUncompressed += chunk.byteLength;
        fileBytes += chunk.byteLength;
        if (totalUncompressed > maxTotalUncompressedBytes) {
          fatalError = new TgmValidationError(
            'INVALID_ZIP',
            `Uncompressed archive size exceeds limit (${maxTotalUncompressedBytes} bytes)`,
          );
          chunks.length = 0;
          file.terminate?.();
          return;
        }
        chunks.push(chunk);
      }
      if (final) {
        const combined = new Uint8Array(fileBytes);
        let offset = 0;
        for (const c of chunks) {
          combined.set(c, offset);
          offset += c.byteLength;
        }
        extracted[file.name] = combined;
      }
    };

    try {
      file.start();
    } catch (err) {
      fatalError = new TgmValidationError(
        'INVALID_ZIP',
        `Unsupported compression method for "${file.name}": ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  });

  unzipper.register(UnzipPassThrough);
  unzipper.register(UnzipInflate);

  try {
    for (let offset = 0; offset < bytes.byteLength; offset += ZIP_STREAM_CHUNK_BYTES) {
      const end = Math.min(offset + ZIP_STREAM_CHUNK_BYTES, bytes.byteLength);
      unzipper.push(bytes.subarray(offset, end), end === bytes.byteLength);
      if (fatalError) break;
    }
  } catch (err) {
    if (fatalError) throw fatalError;
    throw new TgmValidationError(
      'INVALID_ZIP',
      `Failed to decode .tgm ZIP archive: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (fatalError) {
    throw fatalError;
  }
  if (entryCount === 0) {
    throw new TgmValidationError('INVALID_ZIP', 'ZIP archive contains no readable file entries');
  }
  return extracted;
}

/**
 * Encodes a pre-validated manifest and file map into a `.tgm` ZIP archive.
 */
export function encodeTgmMod(manifest: TgmManifest, files: Record<string, Uint8Array>): Uint8Array {
  const validated = TgmManifestSchema.safeParse(manifest);
  if (!validated.success) {
    throw new TgmValidationError('MANIFEST_INVALID', validated.error.message);
  }
  const archiveMap: Record<string, Uint8Array> = {
    [TGM_MANIFEST_PATH]: new TextEncoder().encode(`${JSON.stringify(validated.data, null, 2)}\n`),
  };
  const sortedPaths = Object.keys(files).sort();
  for (const relPath of sortedPaths) {
    if (isForbiddenTgmMediaPath(relPath)) {
      throw new TgmValidationError(
        'FORBIDDEN_MEDIA_FILE',
        `Media asset "${relPath}" is forbidden inside .tgm packages`,
      );
    }
    if (!isSafeTgmFilePath(relPath)) {
      throw new TgmValidationError('PATH_TRAVERSAL', `Unsafe file path "${relPath}"`);
    }
    archiveMap[relPath] = files[relPath]!;
  }
  return zipSync(archiveMap, { level: 6 });
}

/**
 * Builds and verifies a `.tgm` archive from high-level metadata and raw files,
 * automatically computing SHA-256 digests and byte lengths.
 */
export async function createTgmModArchive(input: CreateTgmModInput): Promise<{
  bytes: Uint8Array;
  mod: TgmModData;
}> {
  const fileBytes: Record<string, Uint8Array> = {};
  const fileDigests: Record<string, TgmFileDigest> = {};

  for (const [relPath, content] of Object.entries(input.files)) {
    if (isForbiddenTgmMediaPath(relPath)) {
      throw new TgmValidationError(
        'FORBIDDEN_MEDIA_FILE',
        `Media asset "${relPath}" is forbidden inside .tgm packages`,
      );
    }
    if (!isSafeTgmFilePath(relPath)) {
      throw new TgmValidationError('PATH_TRAVERSAL', `Unsafe file path "${relPath}"`);
    }
    const bytes = toUint8Array(content);
    fileBytes[relPath] = bytes;
    fileDigests[relPath] = {
      sha256: await computeSha256Hex(bytes),
      size: bytes.byteLength,
    };
  }

  const parsedManifest = TgmManifestSchema.safeParse({
    schemaVersion: 1,
    gameId: input.gameId,
    title: input.title,
    subtitle: input.subtitle,
    playerRange: input.playerRange,
    minPlayers: input.minPlayers,
    maxPlayers: input.maxPlayers,
    rendererKind: input.rendererKind,
    version: input.version,
    sdkVersion: input.sdkVersion ?? `^${PLATFORM_SDK_VERSION}`,
    profile: input.profile,
    playtestScenarios: [...(input.playtestScenarios ?? [])],
    entries: input.entries,
    files: fileDigests,
  });
  if (!parsedManifest.success) {
    throw new TgmValidationError('MANIFEST_INVALID', parsedManifest.error.message);
  }

  const bytes = encodeTgmMod(parsedManifest.data, fileBytes);
  const mod = await decodeAndVerifyTgmMod(bytes);
  return { bytes, mod };
}

/**
 * Decodes and strictly verifies a `.tgm` ZIP archive with streaming ZIP bomb protection,
 * path traversal checks, manifest schema, sdkVersion compatibility, zero undeclared files,
 * zero media files, per-file byte length + SHA-256, slots.json, publicSummary, and rules safety.
 */
export async function decodeAndVerifyTgmMod(
  bytes: Uint8Array,
  options?: DecodeTgmOptions,
): Promise<TgmModData> {
  const maxArchiveBytes = options?.maxArchiveBytes ?? DEFAULT_MAX_TGM_ARCHIVE_BYTES;
  const maxUncompressed = options?.maxTotalUncompressedBytes ?? DEFAULT_MAX_TGM_UNCOMPRESSED_BYTES;
  const maxEntries = options?.maxEntries ?? DEFAULT_MAX_TGM_ENTRIES;
  const expectedSdkVersion = options?.expectedSdkVersion ?? PLATFORM_SDK_VERSION;

  if (bytes.byteLength > maxArchiveBytes) {
    throw new TgmValidationError(
      'INVALID_ZIP',
      `Archive exceeds max size limit (${maxArchiveBytes} bytes)`,
    );
  }

  const unzipped = unzipTgmSafely(bytes, maxEntries, maxUncompressed);
  const entryNames = Object.keys(unzipped);

  const manifestBytes = Object.hasOwn(unzipped, TGM_MANIFEST_PATH)
    ? unzipped[TGM_MANIFEST_PATH]
    : undefined;
  if (!manifestBytes) {
    throw new TgmValidationError('MISSING_MANIFEST', `Missing ${TGM_MANIFEST_PATH} in archive`);
  }

  let rawManifest: unknown;
  try {
    rawManifest = JSON.parse(decodeUtf8Strict(manifestBytes, TGM_MANIFEST_PATH));
  } catch (err) {
    if (err instanceof TgmValidationError) throw err;
    throw new TgmValidationError('MANIFEST_INVALID', `${TGM_MANIFEST_PATH} is not valid JSON`);
  }

  const parsedManifest = TgmManifestSchema.safeParse(rawManifest);
  if (!parsedManifest.success) {
    throw new TgmValidationError('MANIFEST_INVALID', parsedManifest.error.message);
  }
  const manifest = parsedManifest.data;

  if (!isSdkVersionCompatible(manifest.sdkVersion, expectedSdkVersion)) {
    throw new TgmValidationError(
      'SDK_INCOMPATIBLE',
      `Mod requires SDK "${manifest.sdkVersion}", incompatible with platform SDK "${expectedSdkVersion}"`,
    );
  }

  for (const name of entryNames) {
    if (name === TGM_MANIFEST_PATH) continue;
    if (!Object.hasOwn(manifest.files, name)) {
      throw new TgmValidationError(
        'UNDECLARED_FILE',
        `Archive contains undeclared file "${name}" not listed in manifest.files`,
      );
    }
  }

  const verifiedFiles: Record<string, Uint8Array> = {};
  for (const [relPath, digest] of Object.entries(manifest.files)) {
    const fileData = Object.hasOwn(unzipped, relPath) ? unzipped[relPath] : undefined;
    if (!fileData) {
      throw new TgmValidationError('MISSING_FILE', `Declared file "${relPath}" missing from archive`);
    }
    if (fileData.byteLength !== digest.size) {
      throw new TgmValidationError(
        'SIZE_MISMATCH',
        `File "${relPath}" byte length ${fileData.byteLength} does not match manifest size ${digest.size}`,
      );
    }
    const actualSha = await computeSha256Hex(fileData);
    if (actualSha !== digest.sha256.toLowerCase()) {
      throw new TgmValidationError(
        'CHECKSUM_MISMATCH',
        `File "${relPath}" SHA-256 mismatch (expected ${digest.sha256.toLowerCase()}, got ${actualSha})`,
      );
    }
    verifiedFiles[relPath] = fileData;
  }

  const slotsBytes = verifiedFiles[manifest.entries.slots]!;
  let slots: GameSlotsManifest;
  try {
    const rawSlots = JSON.parse(decodeUtf8Strict(slotsBytes, manifest.entries.slots));
    slots = validateSlotsManifest(rawSlots);
  } catch (err) {
    throw new TgmValidationError(
      'SLOTS_INVALID',
      `Invalid slots.json: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (slots.gameId !== manifest.gameId) {
    throw new TgmValidationError(
      'SLOTS_INVALID',
      `slots.json gameId "${slots.gameId}" does not match manifest gameId "${manifest.gameId}"`,
    );
  }

  let publicSummary: TgmPublicSummary | undefined;
  if (manifest.entries.publicSummary) {
    const summaryBytes = verifiedFiles[manifest.entries.publicSummary]!;
    let rawSummary: unknown;
    try {
      rawSummary = JSON.parse(decodeUtf8Strict(summaryBytes, manifest.entries.publicSummary));
    } catch (err) {
      if (err instanceof TgmValidationError) throw err;
      throw new TgmValidationError('MANIFEST_INVALID', 'public-summary.json is not valid JSON');
    }
    const parsedSummary = TgmPublicSummarySchema.safeParse(rawSummary);
    if (!parsedSummary.success) {
      throw new TgmValidationError('MANIFEST_INVALID', parsedSummary.error.message);
    }
    if (parsedSummary.data.gameId !== manifest.gameId) {
      throw new TgmValidationError(
        'MANIFEST_INVALID',
        `public-summary.json gameId "${parsedSummary.data.gameId}" does not match manifest gameId "${manifest.gameId}"`,
      );
    }
    publicSummary = parsedSummary.data;
  }

  const rulesSource = decodeUtf8Strict(verifiedFiles[manifest.entries.rules]!, manifest.entries.rules);
  const violations = scanRulesModuleSafety(rulesSource);
  if (violations.length > 0) {
    throw new TgmValidationError('UNSAFE_RULES_MODULE', violations.join('; '));
  }

  const archiveSha256 = await computeSha256Hex(bytes);
  return {
    manifest,
    slots,
    ...(publicSummary ? { publicSummary } : {}),
    files: verifiedFiles,
    archiveSha256,
  };
}
