import {
  getMimeTypeFromPath,
  type CropMeta,
  type TgpImageMimeType,
} from '@factory/asset-kit';

export interface CropAdjustment {
  zoom: number;
  offsetX: number;
  offsetY: number;
}

export const DEFAULT_CROP: CropAdjustment = { zoom: 1, offsetX: 0, offsetY: 0 };

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function formatTransformPct(value: number): string {
  const rounded = Number(value.toFixed(4));
  return `${Math.abs(rounded) < 1e-6 ? 0 : rounded}%`;
}

export function computePreviewTransform(crop: CropAdjustment): string {
  const zoom = clamp(crop.zoom, 1, 3);
  const maxShift = (1 - 1 / zoom) * 100;
  const tx = formatTransformPct(-clamp(crop.offsetX, -0.5, 0.5) * maxShift);
  const ty = formatTransformPct(-clamp(crop.offsetY, -0.5, 0.5) * maxShift);
  return `scale(${zoom}) translate(${tx}, ${ty})`;
}

export function copyUint8Array(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength));
  copy.set(bytes);
  return copy;
}

export function createBytesBlob(bytes: Uint8Array, mimeType: string): Blob {
  return new Blob([copyUint8Array(bytes)], { type: mimeType });
}

const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function bytesToDataUrl(bytes: Uint8Array, mimeType: string): string {
  if (typeof globalThis.btoa === 'function') {
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return `data:${mimeType};base64,${globalThis.btoa(binary)}`;
  }
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i] ?? 0;
    const b1 = bytes[i + 1];
    const b2 = bytes[i + 2];
    const triple = (b0 << 16) | ((b1 ?? 0) << 8) | (b2 ?? 0);
    out += BASE64_CHARS[(triple >> 18) & 0x3f];
    out += BASE64_CHARS[(triple >> 12) & 0x3f];
    out += b1 === undefined ? '=' : BASE64_CHARS[(triple >> 6) & 0x3f];
    out += b2 === undefined ? '=' : BASE64_CHARS[triple & 0x3f];
  }
  return `data:${mimeType};base64,${out}`;
}

export function computeCropMeta(crop: CropAdjustment): CropMeta {
  const zoom = clamp(crop.zoom, 1, 3);
  const offsetX = clamp(crop.offsetX, -0.5, 0.5);
  const offsetY = clamp(crop.offsetY, -0.5, 0.5);
  const width = Number((1 / zoom).toFixed(4));
  const height = Number((1 / zoom).toFixed(4));
  const x = Number(Math.max(0, (1 - width) * (0.5 + offsetX)).toFixed(4));
  const y = Number(Math.max(0, (1 - height) * (0.5 + offsetY)).toFixed(4));
  return { x, y, width, height, scale: Number(zoom.toFixed(4)) };
}

export function cropMetaToAdjustment(cropMeta?: CropMeta): CropAdjustment {
  if (!cropMeta) return { ...DEFAULT_CROP };
  const zoom = clamp(cropMeta.scale ?? 1 / Math.max(0.1, cropMeta.width), 1, 3);
  const spanX = 1 - cropMeta.width;
  const spanY = 1 - cropMeta.height;
  const offsetX = spanX > 1e-4 ? clamp(cropMeta.x / spanX - 0.5, -0.5, 0.5) : 0;
  const offsetY = spanY > 1e-4 ? clamp(cropMeta.y / spanY - 0.5, -0.5, 0.5) : 0;
  return { zoom, offsetX, offsetY };
}

export async function readBlobAsBytes(blob: Blob, label = 'blob'): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === 'function') {
    return new Uint8Array(await blob.arrayBuffer());
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error ?? new Error(`Failed to read ${label}`));
    reader.readAsArrayBuffer(blob);
  });
}

export async function readFileAsBytes(file: File): Promise<Uint8Array> {
  return readBlobAsBytes(file, `file "${file.name}"`);
}

export function inferMimeTypeFromFile(file: File): string {
  const byExtension = getMimeTypeFromPath(file.name);
  if (byExtension) return byExtension;
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (file.type && file.type.toLowerCase() !== 'application/octet-stream') {
    return file.type.toLowerCase();
  }
  const hasDotExt = /\.[a-z0-9]+$/i.test(lower);
  if (hasDotExt) return 'application/octet-stream';
  return 'image/png';
}

function fallbackTgpMimeType(mimeType: string): TgpImageMimeType {
  if (mimeType === 'image/svg+xml') return 'image/svg+xml';
  if (mimeType === 'image/webp') return 'image/webp';
  return 'image/png';
}

async function renderCanvasCrop(
  sourceBytes: Uint8Array,
  sourceMimeType: string,
  aspectRatio: number,
  cropMeta: CropMeta,
): Promise<{ bytes: Uint8Array; mimeType: TgpImageMimeType } | null> {
  if (
    typeof document === 'undefined' ||
    typeof Image === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return null;
  }

  const canvas = document.createElement('canvas');
  let ctx: CanvasRenderingContext2D | null = null;
  try {
    ctx = canvas.getContext('2d');
  } catch {
    return null;
  }
  if (!ctx || typeof canvas.toBlob !== 'function') return null;

  const targetWidth = 512;
  const targetHeight = Math.max(32, Math.round(targetWidth / aspectRatio));
  canvas.width = targetWidth;
  canvas.height = targetHeight;

  const tempUrl = URL.createObjectURL(createBytesBlob(sourceBytes, sourceMimeType));
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Image decode unavailable'));
      el.src = tempUrl;
    });
    if (img.naturalWidth <= 0 || img.naturalHeight <= 0) return null;

    const srcAspect = img.naturalWidth / img.naturalHeight;
    const baseW = srcAspect > aspectRatio ? img.naturalHeight * aspectRatio : img.naturalWidth;
    const baseH = srcAspect > aspectRatio ? img.naturalHeight : img.naturalWidth / aspectRatio;
    const sx = (img.naturalWidth - baseW) / 2 + cropMeta.x * baseW;
    const sy = (img.naturalHeight - baseH) / 2 + cropMeta.y * baseH;
    const sw = Math.max(1, cropMeta.width * baseW);
    const sh = Math.max(1, cropMeta.height * baseH);

    ctx.clearRect(0, 0, targetWidth, targetHeight);
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, targetWidth, targetHeight);

    const outBlob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((result) => resolve(result), 'image/webp', 0.92);
    });
    if (!outBlob) return null;
    const outBytes = await readBlobAsBytes(outBlob, 'canvas output');
    return {
      bytes: outBytes,
      mimeType: outBlob.type === 'image/png' ? 'image/png' : 'image/webp',
    };
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(tempUrl);
  }
}

export async function normalizeImageForSlot(
  sourceBytes: Uint8Array,
  sourceMimeType: string,
  aspectRatio: number,
  crop: CropAdjustment,
): Promise<{ bytes: Uint8Array; mimeType: TgpImageMimeType; cropMeta: CropMeta }> {
  const cropMeta = computeCropMeta(crop);
  if (sourceMimeType === 'image/svg+xml') {
    return { bytes: copyUint8Array(sourceBytes), mimeType: 'image/svg+xml', cropMeta };
  }
  const normalized = await renderCanvasCrop(sourceBytes, sourceMimeType, aspectRatio, cropMeta);
  if (normalized) {
    return { ...normalized, cropMeta };
  }
  return {
    bytes: copyUint8Array(sourceBytes),
    mimeType: fallbackTgpMimeType(sourceMimeType),
    cropMeta,
  };
}
