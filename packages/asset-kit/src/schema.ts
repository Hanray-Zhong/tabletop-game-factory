import { z } from 'zod';

export const ASSET_TYPES = [
  'card',
  'board',
  'board-zone',
  'player-board',
  'tile',
  'token',
  'dice-face',
  'icon',
  'marker',
  'background',
  'model-3d',
  'material-texture',
  'hdri-env',
] as const;

export type AssetType = (typeof ASSET_TYPES)[number];

export const NON_2D_ASSET_TYPES = [
  'model-3d',
  'material-texture',
  'hdri-env',
] as const;

export type Non2dAssetType = (typeof NON_2D_ASSET_TYPES)[number];

export function isNon2dAssetType(type: AssetType): type is Non2dAssetType {
  return (NON_2D_ASSET_TYPES as readonly string[]).includes(type);
}

export const RENDER_MODES = ['full-card', 'artwork-only'] as const;

export type RenderMode = (typeof RENDER_MODES)[number];

export const TGP_IMAGE_MIME_TYPES = ['image/png', 'image/webp', 'image/svg+xml'] as const;

export type TgpImageMimeType = (typeof TGP_IMAGE_MIME_TYPES)[number];

export const TGP_ASSET_MIME_TYPES = [
  'image/png',
  'image/webp',
  'image/svg+xml',
  'model/gltf-binary',
  'model/gltf+json',
  'image/vnd.radiance',
  'image/x-exr',
] as const;

export type TgpAssetMimeType = (typeof TGP_ASSET_MIME_TYPES)[number];

const SAFE_SLOT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const SAFE_ASSET_PATH_PATTERNS = [
  /^images\/(?:[^/\\]+\/)*[^/\\]+\.(?:png|webp|svg)$/i,
  /^models\/(?:[^/\\]+\/)*[^/\\]+\.(?:glb|gltf)$/i,
  /^textures\/(?:[^/\\]+\/)*[^/\\]+\.(?:png|webp)$/i,
  /^env\/(?:[^/\\]+\/)*[^/\\]+\.(?:hdr|exr|png|webp)$/i,
];
const COORD_EPSILON = 1e-9;

export function isValidSlotId(slotId: string): boolean {
  return SAFE_SLOT_ID_RE.test(slotId) && !slotId.includes('..');
}

export function getMimeTypeFromPath(path: string): TgpAssetMimeType | null {
  const lower = path.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  if (lower.endsWith('.glb')) return 'model/gltf-binary';
  if (lower.endsWith('.gltf')) return 'model/gltf+json';
  if (lower.endsWith('.hdr')) return 'image/vnd.radiance';
  if (lower.endsWith('.exr')) return 'image/x-exr';
  return null;
}

export function isSafeTgpAssetPath(path: string): boolean {
  if (!path || path.includes('\0') || path.includes('\\') || path.includes(':')) {
    return false;
  }
  if (path.startsWith('/')) return false;
  const segments = path.split('/');
  if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) {
    return false;
  }
  return SAFE_ASSET_PATH_PATTERNS.some((pattern) => pattern.test(path));
}

export const isSafeTgpImagePath = isSafeTgpAssetPath;

export const NormalizedHotspotSchema = z
  .object({
    id: z.string().min(1),
    label: z.string().min(1).optional(),
    x: z.number().finite().min(0).max(1),
    y: z.number().finite().min(0).max(1),
    width: z.number().finite().positive().max(1),
    height: z.number().finite().positive().max(1),
  })
  .superRefine((hotspot, ctx) => {
    if (hotspot.x + hotspot.width > 1 + COORD_EPSILON) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Hotspot "${hotspot.id}" exceeds horizontal [0, 1] bounds`,
        path: ['width'],
      });
    }
    if (hotspot.y + hotspot.height > 1 + COORD_EPSILON) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Hotspot "${hotspot.id}" exceeds vertical [0, 1] bounds`,
        path: ['height'],
      });
    }
  });

export type NormalizedHotspot = z.infer<typeof NormalizedHotspotSchema>;

export const SlotPlaceholderMetaSchema = z.object({
  label: z.string().min(1),
  colorGroup: z.string().min(1),
  symbol: z.string().optional(),
  descriptionTemplate: z.string().optional(),
});

export type SlotPlaceholderMeta = z.infer<typeof SlotPlaceholderMetaSchema>;

export const SlotSafeAreaSchema = z.object({
  inset: z.number().finite().min(0).max(0.5),
});

export type SlotSafeArea = z.infer<typeof SlotSafeAreaSchema>;

export const Model3dMetaSchema = z.object({
  boundsCm: z.tuple([
    z.number().finite().positive(),
    z.number().finite().positive(),
    z.number().finite().positive(),
  ]),
  upAxis: z.enum(['Y', 'Z']),
  pivot: z.enum(['bottom-center', 'center']),
  allowedFormats: z.array(z.enum(['glb', 'gltf'])).min(1),
  maxTriangles: z.number().int().positive().optional(),
});

export type Model3dMeta = z.infer<typeof Model3dMetaSchema>;

export const AssetSlotSpecSchema = z
  .object({
    slotId: z.string().min(1).refine(isValidSlotId, {
      message: 'slotId must be a safe identifier without path traversal',
    }),
    assetType: z.enum(ASSET_TYPES),
    aspectRatio: z.number().finite().positive(),
    allowedRenderModes: z
      .array(z.enum(RENDER_MODES))
      .min(1)
      .refine((modes) => new Set(modes).size === modes.length, {
        message: 'allowedRenderModes must not contain duplicates',
      }),
    placeholder: SlotPlaceholderMetaSchema,
    hotspots: z.array(NormalizedHotspotSchema).optional(),
    safeArea: SlotSafeAreaSchema.optional(),
    model3dMeta: Model3dMetaSchema.optional(),
  })
  .superRefine((slot, ctx) => {
    if (slot.assetType === 'model-3d' && !slot.model3dMeta) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Slot "${slot.slotId}" with assetType "model-3d" requires model3dMeta`,
        path: ['model3dMeta'],
      });
    }
    if (!slot.hotspots) return;
    const seenIds = new Set<string>();
    for (const hotspot of slot.hotspots) {
      if (seenIds.has(hotspot.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Duplicate hotspot id "${hotspot.id}" in slot "${slot.slotId}"`,
          path: ['hotspots'],
        });
      }
      seenIds.add(hotspot.id);
    }
  });

export type AssetSlotSpec = z.infer<typeof AssetSlotSpecSchema>;

export const GameSlotsManifestSchema = z
  .object({
    gameId: z.string().min(1),
    schemaVersion: z.number().int().positive(),
    defaultStrings: z.record(z.string(), z.string()),
    slots: z.array(AssetSlotSpecSchema),
  })
  .superRefine((manifest, ctx) => {
    const seenSlotIds = new Set<string>();
    for (const slot of manifest.slots) {
      if (seenSlotIds.has(slot.slotId)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Duplicate slotId "${slot.slotId}" in GameSlotsManifest`,
          path: ['slots'],
        });
      }
      seenSlotIds.add(slot.slotId);
    }
  });

export type GameSlotsManifest = z.infer<typeof GameSlotsManifestSchema>;

/**
 * Validates and returns a typed GameSlotsManifest, throwing ZodError on invalid schemas.
 */
export function validateSlotsManifest(raw: unknown): GameSlotsManifest {
  return GameSlotsManifestSchema.parse(raw);
}

export const CropMetaSchema = z.object({
  x: z.number().finite().min(0),
  y: z.number().finite().min(0),
  width: z.number().finite().positive(),
  height: z.number().finite().positive(),
  scale: z.number().finite().positive().optional(),
});

export type CropMeta = z.infer<typeof CropMetaSchema>;

export const TgpSlotMappingSchema = z.object({
  path: z.string().min(1).refine(isSafeTgpAssetPath, {
    message:
      'Asset path must reside under images/, models/, textures/, or env/ with a supported extension',
  }),
  renderMode: z.enum(RENDER_MODES).optional(),
  sha256: z.string().min(1),
  cropMeta: CropMetaSchema.optional(),
});

export type TgpSlotMapping = z.infer<typeof TgpSlotMappingSchema>;

export const TgpManifestSchema = z
  .object({
    packId: z.string().min(1),
    gameId: z.string().min(1),
    schemaVersion: z.number().int().positive(),
    name: z.string().min(1),
    version: z.string().min(1),
    defaultRenderMode: z.enum(RENDER_MODES),
    slotMappings: z.record(z.string(), TgpSlotMappingSchema),
  })
  .superRefine((manifest, ctx) => {
    for (const slotId of Object.keys(manifest.slotMappings)) {
      if (!isValidSlotId(slotId)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Invalid slotId "${slotId}" in manifest.slotMappings`,
          path: ['slotMappings', slotId],
        });
      }
    }
  });

export type TgpManifest = z.infer<typeof TgpManifestSchema>;
