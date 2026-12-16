export {
  ASSET_TYPES,
  AssetSlotSpecSchema,
  CropMetaSchema,
  GameSlotsManifestSchema,
  NormalizedHotspotSchema,
  RENDER_MODES,
  SlotPlaceholderMetaSchema,
  SlotSafeAreaSchema,
  TGP_IMAGE_MIME_TYPES,
  TgpManifestSchema,
  TgpSlotMappingSchema,
  getMimeTypeFromPath,
  isSafeTgpImagePath,
  isValidSlotId,
  validateSlotsManifest,
  type AssetSlotSpec,
  type AssetType,
  type CropMeta,
  type GameSlotsManifest,
  type NormalizedHotspot,
  type RenderMode,
  type SlotPlaceholderMeta,
  type SlotSafeArea,
  type TgpImageMimeType,
  type TgpManifest,
  type TgpSlotMapping,
} from './schema.js';

export {
  createStringResolver,
  escapePlainText,
  type StringResolver,
} from './strings.js';

export {
  TgpValidationError,
  computeSha256Hex,
  createTgpPackData,
  decodeAndVerifyTgpPack,
  encodeTgpPack,
  type CreateTgpPackInput,
  type TgpImageAsset,
  type TgpPackData,
  type TgpValidationErrorCode,
} from './tgp.js';

export {
  createIdbPackStorage,
  createMemoryPackStorage,
  type ImportPackOptions,
  type PackStorage,
  type StoredPackSummary,
} from './storage.js';

export {
  createAssetResolver,
  type ActivePackMeta,
  type AssetResolver,
  type ResolvedAsset,
} from './resolver.js';

export {
  generateMockPacks,
  type MockPackBundle,
} from './mock-pack.js';

export {
  DefaultPlaceholderCard,
  DefaultPlaceholderDiceFace,
  DefaultPlaceholderIcon,
  DefaultPlaceholderToken,
  type PlaceholderPrimitiveProps,
} from './placeholder.js';
