import {
  createTgpPackData,
  decodeAndVerifyTgpPack,
  encodeTgpPack,
  isNon2dAssetType,
  type AssetSlotSpec,
  type RenderMode,
  type TgpImageAsset,
  type TgpPackData,
  type TgpSlotMapping,
} from '@factory/asset-kit';
import type { DraftSlotEntry } from './CropAlignEditor.js';
import {
  bytesToDataUrl,
  computeCropMeta,
  copyUint8Array,
  createBytesBlob,
  cropMetaToAdjustment,
  DEFAULT_CROP,
  inferMimeTypeFromFile,
  normalizeImageForSlot,
  readFileAsBytes,
} from './image-normalize.js';
import { assetManagerI18n } from './locales/zh-CN.js';
import {
  assertValidModel3dContent,
  isNon2dPath,
  isSupported2dMime,
  resolveTargetPathForSlot,
  validateNon2dMime,
} from './pack-validation.js';
import type { AssetManagerGameEntry } from './PreviewCompare.js';

export { resolveTargetPathForSlot } from './pack-validation.js';

export function derivePackId(
  gameId: string,
  packName: string,
  existingPackId?: string,
  existingPackName?: string,
): string {
  const trimmed = packName.trim();
  if (existingPackId && existingPackName && trimmed === existingPackName) {
    return existingPackId;
  }
  const slug = trimmed
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  if (slug.length > 0) return slug;
  let hash = 2166136261;
  for (let i = 0; i < trimmed.length; i += 1) {
    hash ^= trimmed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `custom-${gameId}-${(hash >>> 0).toString(36)}`;
}

export function packToDraftEntries(
  pack: TgpPackData,
  slots?: readonly AssetSlotSpec[],
): Record<string, DraftSlotEntry> {
  const slotById = new Map((slots ?? []).map((slot) => [slot.slotId, slot]));
  const entries: Record<string, DraftSlotEntry> = {};
  for (const [slotId, image] of Object.entries(pack.images)) {
    const slot = slotById.get(slotId);
    const non2d = slot ? isNon2dAssetType(slot.assetType) : isNon2dPath(image.path);
    const copy = copyUint8Array(image.bytes);
    if (non2d) {
      entries[slotId] = {
        slotId,
        mimeType: image.mimeType,
        bytes: copy,
        sourceBytes: copy,
        sourceMimeType: image.mimeType,
        crop: { ...DEFAULT_CROP },
        needsCropFlush: false,
        ...(image.renderMode && image.renderMode !== pack.manifest.defaultRenderMode
          ? { renderMode: image.renderMode }
          : {}),
      };
      continue;
    }
    const isBakedRaster = image.mimeType !== 'image/svg+xml';
    const crop = isBakedRaster ? { ...DEFAULT_CROP } : cropMetaToAdjustment(image.cropMeta);
    entries[slotId] = {
      slotId,
      mimeType: image.mimeType,
      bytes: copy,
      sourceBytes: copy,
      sourceMimeType: image.mimeType,
      crop,
      cropMeta: image.cropMeta ?? computeCropMeta(crop),
      needsCropFlush: false,
      ...(image.renderMode && image.renderMode !== pack.manifest.defaultRenderMode
        ? { renderMode: image.renderMode }
        : {}),
    };
  }
  return entries;
}

export async function flushDraftEntriesNormalization(
  slots: readonly AssetSlotSpec[],
  entries: Record<string, DraftSlotEntry>,
  cropRevisions: Record<string, number>,
): Promise<Record<string, DraftSlotEntry>> {
  const slotById = new Map(slots.map((slot) => [slot.slotId, slot]));
  const result: Record<string, DraftSlotEntry> = { ...entries };
  for (const [slotId, entry] of Object.entries(entries)) {
    if (!entry.needsCropFlush) continue;
    const slot = slotById.get(slotId);
    if (!slot || isNon2dAssetType(slot.assetType)) continue;
    const targetRev = cropRevisions[slotId] ?? 0;
    cropRevisions[slotId] = targetRev + 1;
    const normalized = await normalizeImageForSlot(
      entry.sourceBytes,
      entry.sourceMimeType,
      slot.aspectRatio,
      entry.crop,
    );
    result[slotId] = {
      ...entry,
      bytes: normalized.bytes,
      mimeType: normalized.mimeType,
      cropMeta: normalized.cropMeta,
      needsCropFlush: false,
    };
  }
  return result;
}

export function buildEphemeralPreviewPack(
  game: AssetManagerGameEntry,
  packName: string,
  defaultRenderMode: RenderMode,
  entries: Record<string, DraftSlotEntry>,
  strings: Record<string, string>,
): TgpPackData {
  const slotById = new Map(game.slots.slots.map((slot) => [slot.slotId, slot]));
  const slotMappings: Record<string, TgpSlotMapping> = {};
  const images: Record<string, TgpImageAsset> = {};
  const placeholderSha = '0'.repeat(64);

  for (const [slotId, entry] of Object.entries(entries)) {
    const slot = slotById.get(slotId);
    const path = resolveTargetPathForSlot(slot, slotId, entry.mimeType);
    const includeCropMeta = !(slot && isNon2dAssetType(slot.assetType)) && Boolean(entry.cropMeta);
    slotMappings[slotId] = {
      path,
      sha256: placeholderSha,
      ...(entry.renderMode ? { renderMode: entry.renderMode } : {}),
      ...(includeCropMeta && entry.cropMeta ? { cropMeta: entry.cropMeta } : {}),
    };
    images[slotId] = {
      slotId,
      path,
      mimeType: entry.mimeType,
      bytes: entry.bytes,
      sha256: placeholderSha,
      ...(entry.renderMode ? { renderMode: entry.renderMode } : {}),
      ...(includeCropMeta && entry.cropMeta ? { cropMeta: entry.cropMeta } : {}),
    };
  }

  return {
    manifest: {
      packId: derivePackId(game.gameId, packName),
      gameId: game.gameId,
      schemaVersion: game.slots.schemaVersion,
      name: packName.trim() || assetManagerI18n.t('draftPackNameFallback', { title: game.title }),
      version: '1.0.0',
      defaultRenderMode,
      slotMappings,
    },
    strings: { ...strings },
    images,
  };
}

export async function buildEncodedPackArchive(params: {
  game: AssetManagerGameEntry;
  packName: string;
  defaultRenderMode: RenderMode;
  entries: Record<string, DraftSlotEntry>;
  strings: Record<string, string>;
  activePack: TgpPackData | null;
}): Promise<{ packId: string; bytes: Uint8Array }> {
  const slotById = new Map(params.game.slots.slots.map((slot) => [slot.slotId, slot]));
  const name =
    params.packName.trim() ||
    assetManagerI18n.t('defaultPackName', { title: params.game.title });
  const packId = derivePackId(
    params.game.gameId,
    name,
    params.activePack?.manifest.packId,
    params.activePack?.manifest.name,
  );
  const packData = await createTgpPackData({
    packId,
    gameId: params.game.gameId,
    schemaVersion: params.game.slots.schemaVersion,
    name,
    version: params.activePack?.manifest.version ?? '1.0.0',
    defaultRenderMode: params.defaultRenderMode,
    strings: params.strings,
    entries: Object.values(params.entries).map((entry) => {
      const slot = slotById.get(entry.slotId);
      const mimeType =
        slot && isNon2dAssetType(slot.assetType)
          ? validateNon2dMime(slot, entry.mimeType)
          : entry.mimeType;
      const targetPath = resolveTargetPathForSlot(slot, entry.slotId, mimeType);
      const non2d = slot ? isNon2dAssetType(slot.assetType) : isNon2dPath(targetPath);
      return {
        slotId: entry.slotId,
        path: targetPath,
        mimeType,
        bytes: entry.bytes,
        ...(!non2d && entry.cropMeta ? { cropMeta: entry.cropMeta } : {}),
        ...(entry.renderMode ? { renderMode: entry.renderMode } : {}),
      };
    }),
  });
  const encoded = encodeTgpPack(packData);
  await decodeAndVerifyTgpPack(encoded, params.game.gameId, params.game.slots.schemaVersion);
  return { packId, bytes: encoded };
}

export async function createDraftEntryFromFile(
  slot: AssetSlotSpec,
  file: File,
  existingRenderMode?: RenderMode,
): Promise<DraftSlotEntry> {
  const sourceBytes = await readFileAsBytes(file);
  const sourceMimeType = inferMimeTypeFromFile(file);

  if (isNon2dAssetType(slot.assetType)) {
    const validatedMime = validateNon2dMime(slot, sourceMimeType);
    await assertValidModel3dContent(slot, validatedMime, sourceBytes);
    return {
      slotId: slot.slotId,
      mimeType: validatedMime,
      bytes: sourceBytes,
      sourceBytes,
      sourceMimeType: validatedMime,
      crop: { ...DEFAULT_CROP },
      needsCropFlush: false,
      ...(existingRenderMode ? { renderMode: existingRenderMode } : {}),
    };
  }

  if (!isSupported2dMime(sourceMimeType)) {
    throw new Error(
      assetManagerI18n.t('errUnsupported2dImageFormat', {
        slotId: slot.slotId,
        fileName: file.name,
      }),
    );
  }

  const crop = { ...DEFAULT_CROP };
  const normalized = await normalizeImageForSlot(sourceBytes, sourceMimeType, slot.aspectRatio, crop);
  return {
    slotId: slot.slotId,
    mimeType: normalized.mimeType,
    bytes: normalized.bytes,
    sourceBytes,
    sourceMimeType,
    crop,
    cropMeta: normalized.cropMeta,
    needsCropFlush: false,
    ...(existingRenderMode ? { renderMode: existingRenderMode } : {}),
  };
}

export async function matchBatchFilesToSlots(
  slots: readonly AssetSlotSpec[],
  fileList: FileList,
  existingEntries: Readonly<Record<string, DraftSlotEntry>>,
): Promise<{
  boundEntries: Record<string, DraftSlotEntry>;
  unmatched: string[];
  firstMatchedId: string | null;
}> {
  const byStem = new Map<string, AssetSlotSpec>(
    slots.map((slot) => [slot.slotId.toLowerCase(), slot]),
  );
  const boundEntries: Record<string, DraftSlotEntry> = {};
  const unmatched: string[] = [];
  let firstMatchedId: string | null = null;

  for (const file of Array.from(fileList)) {
    const targetSlot = byStem.get(file.name.replace(/\.[^.]+$/, '').toLowerCase());
    if (!targetSlot) {
      unmatched.push(file.name);
      continue;
    }
    const existingMode = Object.hasOwn(existingEntries, targetSlot.slotId)
      ? existingEntries[targetSlot.slotId]?.renderMode
      : undefined;
    boundEntries[targetSlot.slotId] = await createDraftEntryFromFile(targetSlot, file, existingMode);
    if (!firstMatchedId) firstMatchedId = targetSlot.slotId;
  }

  return { boundEntries, unmatched, firstMatchedId };
}

export function triggerArchiveDownload(packId: string, bytes: Uint8Array): void {
  const canUseBlobUrl =
    typeof Blob !== 'undefined' &&
    typeof URL !== 'undefined' &&
    typeof URL.createObjectURL === 'function';
  const downloadUrl = canUseBlobUrl
    ? URL.createObjectURL(createBytesBlob(bytes, 'application/zip'))
    : bytesToDataUrl(bytes, 'application/zip');
  const anchor = document.createElement('a');
  anchor.href = downloadUrl;
  anchor.download = `${packId}.tgp`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  if (canUseBlobUrl && typeof URL.revokeObjectURL === 'function') {
    setTimeout(() => URL.revokeObjectURL(downloadUrl), 0);
  }
}
