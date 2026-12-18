export {
  ASSET_TYPES,
  AssetSlotSpecSchema,
  CropMetaSchema,
  GameSlotsManifestSchema,
  Model3dMetaSchema,
  NON_2D_ASSET_TYPES,
  NormalizedHotspotSchema,
  RENDER_MODES,
  SlotPlaceholderMetaSchema,
  SlotSafeAreaSchema,
  TGP_ASSET_MIME_TYPES,
  TGP_IMAGE_MIME_TYPES,
  TgpManifestSchema,
  TgpSlotMappingSchema,
  getMimeTypeFromPath,
  isNon2dAssetType,
  isSafeTgpAssetPath,
  isSafeTgpImagePath,
  isValidSlotId,
  validateSlotsManifest,
  type AssetSlotSpec,
  type AssetType,
  type CropMeta,
  type GameSlotsManifest,
  type Model3dMeta,
  type Non2dAssetType,
  type NormalizedHotspot,
  type RenderMode,
  type SlotPlaceholderMeta,
  type SlotSafeArea,
  type TgpAssetMimeType,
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
  DEFAULT_LOCALE,
  createI18n,
  type I18nInstance,
  type LocaleCode,
} from './i18n.js';

export {
  TgpValidationError,
  assertPackSlotsMatch,
  computeSha256Hex,
  createTgpPackData,
  decodeAndVerifyTgpPack,
  encodeTgpPack,
  evaluatePackSlotMatch,
  type CreateTgpPackInput,
  type TgpImageAsset,
  type TgpMatchSummary,
  type TgpPackData,
  type TgpSlotAsset,
  type TgpValidationErrorCode,
} from './tgp.js';

export {
  createMemoryPackStorage,
  type ImportPackOptions,
  type PackStorage,
  type PackStorageKind,
  type StoredPackMetadata,
  type StoredPackSummary,
} from './storage.js';

export {
  OpfsStorageUnsupportedError,
  createOpfsPackStorage,
  isOpfsStorageSupported,
  type OpfsDirectoryLike,
  type OpfsFileHandleLike,
  type OpfsPackStorageOptions,
  type OpfsWritableLike,
} from './opfs-storage.js';

export {
  LocalApiStorageError,
  createLocalApiPackStorage,
  type LocalApiPackListResponse,
  type LocalApiPackStorageOptions,
} from './local-api-storage.js';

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
  type ClientDiagnosticsHandle,
  type FrameworkAgnosticGameAdapter,
  type GameHostContext,
  type GameRendererKind,
  type HostDiagnosticLogEntry,
  type HostDiagnosticLogLevel,
  type HostDiagnosticSource,
  type MountedHandle,
  type PlaytestScenarioRef,
  type PrototypeHostContext,
  type SlotPreviewContext,
} from './host.js';
