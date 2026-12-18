import {
  assertPackSlotsMatch,
  createTgpPackData,
  decodeAndVerifyTgpPack,
  encodeTgpPack,
  isNon2dAssetType,
  type AssetSlotSpec,
  type AssetType,
  type TgpAssetMimeType,
  type TgpMatchSummary,
  type TgpPackData,
} from '@factory/asset-kit';
import { assetManagerI18n, getAssetTypeLabel } from './locales/zh-CN.js';
import type { AssetManagerGameEntry } from './PreviewCompare.js';

export function extensionForMime(mimeType: TgpAssetMimeType): string {
  switch (mimeType) {
    case 'image/svg+xml':
      return 'svg';
    case 'image/webp':
      return 'webp';
    case 'image/png':
      return 'png';
    case 'model/gltf-binary':
      return 'glb';
    case 'model/gltf+json':
      return 'gltf';
    case 'image/vnd.radiance':
      return 'hdr';
    case 'image/x-exr':
      return 'exr';
  }
}

export function resolveTargetPathForSlot(
  slot: AssetSlotSpec | undefined,
  slotId: string,
  mimeType: TgpAssetMimeType,
): string {
  const ext = extensionForMime(mimeType);
  if (slot?.assetType === 'model-3d') return `models/${slotId}.${ext}`;
  if (slot?.assetType === 'material-texture') return `textures/${slotId}.${ext}`;
  if (slot?.assetType === 'hdri-env') return `env/${slotId}.${ext}`;
  if (mimeType === 'model/gltf-binary' || mimeType === 'model/gltf+json') {
    return `models/${slotId}.${ext}`;
  }
  if (mimeType === 'image/vnd.radiance' || mimeType === 'image/x-exr') {
    return `env/${slotId}.${ext}`;
  }
  return `images/${slotId}.${ext}`;
}

export function isNon2dPath(path: string): boolean {
  return path.startsWith('models/') || path.startsWith('textures/') || path.startsWith('env/');
}

function expectedPathPrefixForType(assetType: AssetType): string {
  if (assetType === 'model-3d') return 'models/';
  if (assetType === 'material-texture') return 'textures/';
  if (assetType === 'hdri-env') return 'env/';
  return 'images/';
}

export function isSupported2dMime(mimeType: string): boolean {
  if (mimeType === 'image/vnd.radiance' || mimeType === 'image/x-exr') return false;
  return mimeType.startsWith('image/');
}

export function validateNon2dMime(slot: AssetSlotSpec, mimeType: string): TgpAssetMimeType {
  if (slot.assetType === 'model-3d') {
    const allowedFormats = slot.model3dMeta?.allowedFormats ?? ['glb', 'gltf'];
    if (mimeType === 'model/gltf-binary' && allowedFormats.includes('glb')) {
      return 'model/gltf-binary';
    }
    if (mimeType === 'model/gltf+json' && allowedFormats.includes('gltf')) {
      return 'model/gltf+json';
    }
    throw new Error(
      assetManagerI18n.t('errUnsupportedModelFormat', {
        slotId: slot.slotId,
        formats: allowedFormats.join(', '),
      }),
    );
  }
  if (slot.assetType === 'material-texture') {
    if (mimeType === 'image/png' || mimeType === 'image/webp') {
      return mimeType;
    }
    throw new Error(assetManagerI18n.t('errUnsupportedTextureFormat', { slotId: slot.slotId }));
  }
  if (
    mimeType === 'image/vnd.radiance' ||
    mimeType === 'image/x-exr' ||
    mimeType === 'image/png' ||
    mimeType === 'image/webp'
  ) {
    return mimeType;
  }
  throw new Error(assetManagerI18n.t('errUnsupportedEnvFormat', { slotId: slot.slotId }));
}

export async function assertValidModel3dContent(
  slot: AssetSlotSpec,
  mimeType: TgpAssetMimeType,
  bytes: Uint8Array,
): Promise<void> {
  if (slot.assetType !== 'model-3d') return;
  try {
    const probePack = await createTgpPackData({
      packId: 'upload-check',
      gameId: 'upload-check',
      schemaVersion: 1,
      name: 'Upload Check',
      version: '1.0.0',
      defaultRenderMode: 'artwork-only',
      entries: [
        {
          slotId: slot.slotId,
          path: resolveTargetPathForSlot(slot, slot.slotId, mimeType),
          mimeType,
          bytes,
        },
      ],
    });
    await decodeAndVerifyTgpPack(encodeTgpPack(probePack), 'upload-check', 1);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(
      assetManagerI18n.t('errInvalid3dContent', {
        slotId: slot.slotId,
        detail,
      }),
    );
  }
}

export interface VerifiedImportResult {
  pack: TgpPackData;
  matchSummary: TgpMatchSummary;
}

export async function verifyImportedPackForGame(
  bytes: Uint8Array,
  game: AssetManagerGameEntry,
): Promise<VerifiedImportResult> {
  const verified = await decodeAndVerifyTgpPack(bytes, game.gameId, game.slots.schemaVersion);
  const matchSummary = assertPackSlotsMatch(verified, game.slots);
  const slotById = new Map(game.slots.slots.map((slot) => [slot.slotId, slot]));

  for (const [slotId, asset] of Object.entries(verified.images)) {
    const slot = slotById.get(slotId);
    if (!slot) continue;
    const expectedPrefix = expectedPathPrefixForType(slot.assetType);

    if (isNon2dAssetType(slot.assetType)) {
      if (!asset.path.startsWith(expectedPrefix)) {
        throw new Error(
          assetManagerI18n.t('errIncompatibleSlotAsset', {
            slotId,
            assetType: getAssetTypeLabel(slot.assetType),
            path: asset.path,
            mimeType: asset.mimeType,
          }),
        );
      }
      validateNon2dMime(slot, asset.mimeType);
      continue;
    }

    if (!asset.path.startsWith(expectedPrefix) || !isSupported2dMime(asset.mimeType)) {
      throw new Error(
        assetManagerI18n.t('errIncompatibleSlotAsset', {
          slotId,
          assetType: getAssetTypeLabel(slot.assetType),
          path: asset.path,
          mimeType: asset.mimeType,
        }),
      );
    }
  }

  return { pack: verified, matchSummary };
}
