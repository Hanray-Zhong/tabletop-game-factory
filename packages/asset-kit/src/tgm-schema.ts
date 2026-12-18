import { z } from 'zod';
import type { GameRendererKind, PlaytestScenarioRef } from './host.js';
import { isValidSlotId, type GameSlotsManifest } from './schema.js';

export const PLATFORM_SDK_VERSION = '0.2.0';

export type TgmModProfile = 'public-1a' | 'private-mod';

export type TgmValidationErrorCode =
  | 'INVALID_ZIP'
  | 'MISSING_MANIFEST'
  | 'MANIFEST_INVALID'
  | 'SDK_INCOMPATIBLE'
  | 'PATH_TRAVERSAL'
  | 'UNDECLARED_FILE'
  | 'MISSING_FILE'
  | 'CHECKSUM_MISMATCH'
  | 'SIZE_MISMATCH'
  | 'SLOTS_INVALID'
  | 'FORBIDDEN_MEDIA_FILE'
  | 'UNSAFE_RULES_MODULE';

export class TgmValidationError extends Error {
  readonly code: TgmValidationErrorCode;

  constructor(code: TgmValidationErrorCode, message: string) {
    super(`${code}: ${message}`);
    this.name = 'TgmValidationError';
    this.code = code;
  }
}

export const TGM_MANIFEST_PATH = 'mod-manifest.json';

const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;
const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;
const ALLOWED_TGM_EXT_RE = /\.(mjs|js|json|css)$/i;
const FORBIDDEN_MEDIA_EXT_RE =
  /\.(png|jpe?g|webp|gif|svg|bmp|ico|avif|tiff?|hdr|exr|glb|gltf|obj|fbx|usdz|stl|pdf|mp3|wav|ogg|flac|mp4|webm|woff2?|ttf|otf|tgp)$/i;
const RESERVED_MOD_IDS = new Set(['import', 'rescan', 'active', 'client', 'server']);

export function isReservedModGameId(gameId: string): boolean {
  return RESERVED_MOD_IDS.has(gameId.toLowerCase());
}

export function isSafeTgmFilePath(relPath: string): boolean {
  if (!relPath || relPath.startsWith('/') || relPath.includes('\\') || relPath.includes('\0')) {
    return false;
  }
  if (relPath === TGM_MANIFEST_PATH) {
    return false;
  }
  const segments = relPath.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') {
      return false;
    }
  }
  return ALLOWED_TGM_EXT_RE.test(relPath);
}

export function isForbiddenTgmMediaPath(relPath: string): boolean {
  return FORBIDDEN_MEDIA_EXT_RE.test(relPath);
}

function isSafeClientJsEntry(relPath: string): boolean {
  return isSafeTgmFilePath(relPath) && relPath.startsWith('client/') && /\.(mjs|js)$/i.test(relPath);
}

function isSafeClientJsonEntry(relPath: string): boolean {
  return isSafeTgmFilePath(relPath) && relPath.startsWith('client/') && /\.json$/i.test(relPath);
}

function isSafeServerRulesEntry(relPath: string): boolean {
  return isSafeTgmFilePath(relPath) && relPath.startsWith('server/') && /\.(mjs|js)$/i.test(relPath);
}

function isSafeSlotsJsonEntry(relPath: string): boolean {
  return isSafeTgmFilePath(relPath) && !relPath.startsWith('server/') && /\.json$/i.test(relPath);
}

interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

function parseSemver(raw: string): ParsedSemver | null {
  const match = SEMVER_RE.exec(raw.trim());
  if (!match) return null;
  const major = Number.parseInt(match[1] ?? '', 10);
  const minor = Number.parseInt(match[2] ?? '', 10);
  const patch = Number.parseInt(match[3] ?? '', 10);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null;
  }
  const prerelease = match[4] ? match[4].split('.') : [];
  if (prerelease.some((id) => id.length === 0)) return null;
  return { major, minor, patch, prerelease };
}

function compareSemver(a: ParsedSemver, b: ParsedSemver): number {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  if (a.patch !== b.patch) return a.patch - b.patch;
  const aPre = a.prerelease;
  const bPre = b.prerelease;
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;
  const maxLen = Math.max(aPre.length, bPre.length);
  for (let i = 0; i < maxLen; i += 1) {
    const x = aPre[i];
    const y = bPre[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const xNum = /^\d+$/.test(x);
    const yNum = /^\d+$/.test(y);
    if (xNum && yNum) {
      const diff = Number.parseInt(x, 10) - Number.parseInt(y, 10);
      if (diff !== 0) return diff;
    } else if (xNum !== yNum) {
      return xNum ? -1 : 1;
    } else if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return 0;
}

function matchesSingleComparator(current: ParsedSemver, token: string): boolean | null {
  if (token === '*') return true;
  if (token.startsWith('^')) {
    const base = parseSemver(token.slice(1));
    if (!base) return null;
    if (compareSemver(current, base) < 0) return false;
    if (base.major > 0) return current.major === base.major;
    if (base.minor > 0) return current.major === 0 && current.minor === base.minor;
    return current.major === 0 && current.minor === 0 && current.patch === base.patch;
  }
  if (token.startsWith('~')) {
    const base = parseSemver(token.slice(1));
    if (!base) return null;
    if (compareSemver(current, base) < 0) return false;
    return current.major === base.major && current.minor === base.minor;
  }
  const opMatch = /^(>=|<=|>|<|=)?(.+)$/.exec(token);
  if (!opMatch) return null;
  const op = opMatch[1] ?? '=';
  const target = parseSemver(opMatch[2] ?? '');
  if (!target) return null;
  const cmp = compareSemver(current, target);
  switch (op) {
    case '>=':
      return cmp >= 0;
    case '<=':
      return cmp <= 0;
    case '>':
      return cmp > 0;
    case '<':
      return cmp < 0;
    default:
      return cmp === 0;
  }
}

/**
 * Checks whether the current platform SDK semver satisfies a mod's declared `sdkVersion` range.
 * Supports `*`, exact `X.Y.Z`, prerelease comparisons, caret `^X.Y.Z`, tilde `~X.Y.Z`, and space-separated comparators.
 */
export function isSdkVersionCompatible(
  range: string,
  currentVersion: string = PLATFORM_SDK_VERSION,
): boolean {
  const current = parseSemver(currentVersion);
  if (!current) return false;
  const trimmed = range.trim();
  if (!trimmed) return false;
  const tokens = trimmed.split(/\s+/);
  for (const token of tokens) {
    const matched = matchesSingleComparator(current, token);
    if (matched === null || !matched) {
      return false;
    }
  }
  return true;
}

export const TgmPlaytestScenarioRefSchema = z.object({
  scenarioId: z.string().min(1).max(128),
  family: z.string().min(1).max(64),
  title: z.string().min(1).max(120),
  description: z.string().max(400),
});

export const TgmFileDigestSchema = z.object({
  sha256: z.string().regex(SHA256_HEX_RE, 'file sha256 must be 64 hex chars'),
  size: z.number().int().min(0),
});

export const TgmEntriesSchema = z
  .object({
    slots: z.string().refine(isSafeSlotsJsonEntry, 'entries.slots must be a non-server .json path'),
    rules: z
      .string()
      .refine(isSafeServerRulesEntry, 'entries.rules must be a server/*.mjs or server/*.js path'),
    app: z
      .string()
      .refine(isSafeClientJsEntry, 'entries.app must be a client/*.mjs or client/*.js path')
      .optional(),
    prototype: z
      .string()
      .refine(isSafeClientJsEntry, 'entries.prototype must be a client/*.mjs or client/*.js path')
      .optional(),
    preview: z
      .string()
      .refine(isSafeClientJsEntry, 'entries.preview must be a client/*.mjs or client/*.js path')
      .optional(),
    publicSummary: z
      .string()
      .refine(isSafeClientJsonEntry, 'entries.publicSummary must be a client/*.json path')
      .optional(),
  })
  .refine((entries) => Boolean(entries.app || entries.prototype), {
    message: 'Mod entries must declare at least one of app or prototype',
  });

export const TgmRendererKindSchema = z.enum([
  'canvas-2d',
  'webgl-2d',
  'webgl-3d',
  'spatial-dom',
]);

export const TgmManifestSchema = z
  .object({
    schemaVersion: z.literal(1),
    gameId: z
      .string()
      .refine(
        (id) => isValidSlotId(id) && !isReservedModGameId(id),
        'gameId must be a safe non-reserved identifier',
      ),
    title: z.string().min(1).max(120),
    subtitle: z.string().max(300),
    playerRange: z.string().min(1).max(40),
    minPlayers: z.number().int().min(1).max(32),
    maxPlayers: z.number().int().min(1).max(32),
    rendererKind: TgmRendererKindSchema,
    version: z.string().regex(SEMVER_RE, 'version must follow semver (e.g. 0.2.0)'),
    sdkVersion: z.string().min(1).max(64),
    profile: z.enum(['public-1a', 'private-mod']),
    playtestScenarios: z.array(TgmPlaytestScenarioRefSchema).default([]),
    entries: TgmEntriesSchema,
    files: z.record(z.string(), TgmFileDigestSchema),
  })
  .superRefine((manifest, ctx) => {
    if (manifest.maxPlayers < manifest.minPlayers) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['maxPlayers'],
        message: 'maxPlayers must be greater than or equal to minPlayers',
      });
    }
    for (const relPath of Object.keys(manifest.files)) {
      if (!isSafeTgmFilePath(relPath)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['files', relPath],
          message: `Unsafe or disallowed file path "${relPath}" in mod manifest`,
        });
      }
      if (relPath.startsWith('server/') && relPath !== manifest.entries.rules) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['files', relPath],
          message: `Secondary server file "${relPath}" is forbidden; rules must be a single self-contained bundle`,
        });
      }
    }
    const entryPaths = [
      manifest.entries.slots,
      manifest.entries.rules,
      manifest.entries.app,
      manifest.entries.prototype,
      manifest.entries.preview,
      manifest.entries.publicSummary,
    ].filter((p): p is string => typeof p === 'string');

    for (const entryPath of entryPaths) {
      if (!Object.hasOwn(manifest.files, entryPath)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['entries'],
          message: `Declared entry "${entryPath}" is missing from manifest.files`,
        });
      }
    }
  });

export type TgmManifest = z.infer<typeof TgmManifestSchema>;
export type TgmFileDigest = z.infer<typeof TgmFileDigestSchema>;
export type TgmEntries = z.infer<typeof TgmEntriesSchema>;

export const TgmPublicSummarySectionSchema = z
  .object({
    clauseId: z.string().min(1),
    heading: z.string().min(1).optional(),
    summary: z.string().optional(),
    headingTemplate: z.string().min(1).optional(),
    summaryTemplate: z.string().optional(),
  })
  .refine((s) => Boolean(s.heading || s.headingTemplate), {
    message: 'Public summary section requires heading or headingTemplate',
  });

export const TgmPublicSummarySchema = z
  .object({
    gameId: z.string().min(1),
    schemaVersion: z.number().int().positive().optional(),
    title: z.string().min(1).optional(),
    titleTemplate: z.string().min(1).optional(),
    sections: z.array(TgmPublicSummarySectionSchema),
  })
  .refine((doc) => Boolean(doc.title || doc.titleTemplate), {
    message: 'Public summary requires title or titleTemplate',
  });

export type TgmPublicSummary = z.infer<typeof TgmPublicSummarySchema>;

export type ModStorageKind = 'local-dir' | 'opfs' | 'memory';

export interface InstalledModSummary {
  gameId: string;
  title: string;
  subtitle: string;
  playerRange: string;
  minPlayers: number;
  maxPlayers: number;
  rendererKind: GameRendererKind;
  version: string;
  sdkVersion: string;
  profile: TgmModProfile;
  hasApp: boolean;
  hasPrototype: boolean;
  hasPreview: boolean;
  entries: TgmEntries;
  slots: GameSlotsManifest;
  publicSummary?: TgmPublicSummary;
  playtestScenarios: readonly PlaytestScenarioRef[];
  archiveSha256: string;
  installedAt: string;
  source: 'server' | 'opfs' | 'memory';
  onlineCapable: boolean;
}

export interface ModStorage {
  readonly kind: ModStorageKind;
  importMod(bytes: Uint8Array): Promise<InstalledModSummary>;
  listMods(): Promise<InstalledModSummary[]>;
  getModFile(gameId: string, relPath: string): Promise<Uint8Array | null>;
  deleteMod(gameId: string): Promise<void>;
}
