import {
  getMimeTypeFromPath,
  isValidSlotId,
  type RenderMode,
  type TgpManifest,
} from './schema.js';
import type { StoredPackSummary } from './storage.js';
import { TgpValidationError, computeSha256Hex, type TgpSlotAsset } from './tgp.js';

export interface OpfsWritableLike {
  write(data: Uint8Array<ArrayBuffer>): Promise<void>;
  close(): Promise<void>;
}

export interface OpfsFileHandleLike {
  getFile(): Promise<{ arrayBuffer(): Promise<ArrayBuffer> }>;
  createWritable(): Promise<OpfsWritableLike>;
}

export interface OpfsDirectoryLike {
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<OpfsDirectoryLike>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<OpfsFileHandleLike>;
  removeEntry(name: string, options?: { recursive?: boolean }): Promise<void>;
}

export interface StoredPackMetaRecord {
  gameId: string;
  packId: string;
  schemaVersion: number;
  name: string;
  version: string;
  defaultRenderMode: RenderMode;
  slotCount: number;
  importedAt: string;
  opfsRevision: string;
  manifest: TgpManifest;
  strings: Record<string, string>;
}

export class OpfsStorageUnsupportedError extends Error {
  readonly code = 'OPFS_UNSUPPORTED' as const;

  constructor(
    message = '当前浏览器不支持 OPFS 私有文件系统（或未处于安全上下文），请升级至新版 Chrome、Edge、Safari 或 Firefox。',
  ) {
    super(message);
    this.name = 'OpfsStorageUnsupportedError';
  }
}

/**
 * Checks whether the current modern browser runtime supports both OPFS and IndexedDB.
 */
export function isOpfsStorageSupported(): boolean {
  const nav = globalThis.navigator as
    | (Navigator & { storage?: { getDirectory?: () => Promise<unknown> } })
    | undefined;
  return (
    typeof globalThis.indexedDB !== 'undefined' &&
    typeof nav?.storage?.getDirectory === 'function'
  );
}

export function assertSafeOpfsSegment(value: string, label: string): void {
  if (!isValidSlotId(value)) {
    throw new TgpValidationError('MANIFEST_INVALID', `Invalid ${label} "${value}" for OPFS path`);
  }
}

export function slotFileNameForAsset(slotId: string, archivePath: string): string {
  assertSafeOpfsSegment(slotId, 'slotId');
  const dotIdx = archivePath.lastIndexOf('.');
  const rawExt = dotIdx >= 0 ? archivePath.slice(dotIdx + 1).toLowerCase() : 'bin';
  const safeExt = /^[a-z0-9]{1,8}$/.test(rawExt) ? rawExt : 'bin';
  return `${slotId}.${safeExt}`;
}

export function copyToArrayBufferBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength));
  copy.set(bytes);
  return copy;
}

export function generateRevisionId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `rev-${globalThis.crypto.randomUUID()}`;
  }
  return `rev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function metaRecordToSummary(
  record: StoredPackMetaRecord,
  activePackId: string | null,
): StoredPackSummary {
  return {
    packId: record.packId,
    gameId: record.gameId,
    schemaVersion: record.schemaVersion,
    name: record.name,
    version: record.version,
    defaultRenderMode: record.defaultRenderMode,
    slotCount: record.slotCount,
    importedAt: record.importedAt,
    active: activePackId === record.packId,
  };
}

export function defaultGetOpfsRootDirectory(): Promise<OpfsDirectoryLike> {
  const nav = globalThis.navigator as
    | (Navigator & { storage?: { getDirectory?: () => Promise<OpfsDirectoryLike> } })
    | undefined;
  if (typeof nav?.storage?.getDirectory !== 'function') {
    return Promise.reject(new OpfsStorageUnsupportedError());
  }
  return nav.storage.getDirectory();
}

export async function defaultPersistOpfsStorage(): Promise<boolean> {
  const nav = globalThis.navigator as
    | (Navigator & { storage?: { persist?: () => Promise<boolean> } })
    | undefined;
  if (typeof nav?.storage?.persist !== 'function') {
    return false;
  }
  try {
    return await nav.storage.persist();
  } catch {
    return false;
  }
}

export async function getOptionalOpfsDirectory(
  parent: OpfsDirectoryLike,
  name: string,
): Promise<OpfsDirectoryLike | null> {
  try {
    return await parent.getDirectoryHandle(name, { create: false });
  } catch {
    return null;
  }
}

export async function writeSlotFileToOpfsDir(
  dir: OpfsDirectoryLike,
  fileName: string,
  bytes: Uint8Array,
): Promise<void> {
  const handle = await dir.getFileHandle(fileName, { create: true });
  const writable = await handle.createWritable();
  try {
    await writable.write(copyToArrayBufferBytes(bytes));
  } finally {
    await writable.close();
  }
}

export async function readVerifiedSlotFromOpfsDir(
  revDir: OpfsDirectoryLike,
  meta: StoredPackMetaRecord,
  slotId: string,
): Promise<TgpSlotAsset | null> {
  const mapping = Object.hasOwn(meta.manifest.slotMappings, slotId)
    ? meta.manifest.slotMappings[slotId]
    : undefined;
  if (!mapping) return null;

  const mimeType = getMimeTypeFromPath(mapping.path);
  if (!mimeType) {
    throw new TgpValidationError(
      'MANIFEST_INVALID',
      `Unsupported stored slot path "${mapping.path}" for slot "${slotId}"`,
    );
  }

  const fileName = slotFileNameForAsset(slotId, mapping.path);
  let fileHandle: OpfsFileHandleLike;
  try {
    fileHandle = await revDir.getFileHandle(fileName, { create: false });
  } catch {
    throw new TgpValidationError(
      'MISSING_IMAGE',
      `Stored OPFS binary missing for slot "${slotId}" in pack "${meta.packId}"`,
    );
  }

  const file = await fileHandle.getFile();
  const bytes = new Uint8Array(await file.arrayBuffer());
  const actualSha = await computeSha256Hex(bytes);
  if (actualSha !== mapping.sha256.toLowerCase()) {
    throw new TgpValidationError(
      'CHECKSUM_MISMATCH',
      `Stored OPFS checksum mismatch for slot "${slotId}" in pack "${meta.packId}"`,
    );
  }

  return {
    slotId,
    path: mapping.path,
    mimeType,
    bytes,
    sha256: actualSha,
    ...(mapping.renderMode ? { renderMode: mapping.renderMode } : {}),
    ...(mapping.cropMeta ? { cropMeta: { ...mapping.cropMeta } } : {}),
  };
}
