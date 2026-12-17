import type {
  HostDiagnosticLogEntry,
  HostDiagnosticLogLevel,
  HostDiagnosticSource,
} from '@factory/asset-kit';
import { redactSensitive } from '@factory/core';

export const MAX_PAYLOAD_BYTES = 28 * 1024;
export const MAX_MESSAGE_LENGTH = 2048;
export const MAX_STACK_LENGTH = 4096;

const VALID_LEVELS = new Set<HostDiagnosticLogLevel>(['debug', 'info', 'warn', 'error']);
const VALID_SOURCES = new Set<HostDiagnosticSource>(['server', 'client', 'game', 'playtest']);

export interface ClientDiagnosticsContext {
  gameId?: string;
  roomCode?: string;
}

export interface ClientLogUploadEntry {
  level: HostDiagnosticLogLevel;
  source: 'client' | 'game' | 'playtest';
  event: string;
  message: string;
  ts: string;
  clientSessionId?: string;
  requestId?: string;
  gameId?: string;
  roomCode?: string;
  playerId?: string;
  errorCode?: string;
  stack?: string;
  meta?: Record<string, unknown>;
}

export interface ClientLogsUploadPayload {
  clientSessionId: string;
  gameId?: string;
  roomCode?: string;
  entries: ClientLogUploadEntry[];
}

export function generateClientSessionId(): string {
  const cryptoObj = globalThis.crypto;
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
    const hex = cryptoObj.randomUUID().replace(/-/g, '').slice(0, 16);
    return `cs_${hex}`;
  }
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    const bytes = new Uint8Array(8);
    cryptoObj.getRandomValues(bytes);
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `cs_${hex}`;
  }
  let hex = '';
  for (let i = 0; i < 16; i += 1) {
    hex += Math.floor(Math.random() * 16).toString(16);
  }
  return `cs_${hex}`;
}

export function normalizeOptionalTrimmed(value: unknown, maxLen: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;
  const scrubbed = redactSensitive(trimmed, { maxStringLength: maxLen }).trim();
  if (scrubbed.length === 0) return undefined;
  return scrubbed.slice(0, maxLen);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function measureUtf8Bytes(text: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).byteLength;
  }
  return text.length * 3;
}

export function extractErrorDetails(err: unknown): { stack?: string; errorCode?: string } {
  if (!err || typeof err !== 'object') return {};
  const record = err as { stack?: unknown; code?: unknown };
  const stack =
    typeof record.stack === 'string' && record.stack.length > 0
      ? redactSensitive(record.stack, { maxStringLength: MAX_STACK_LENGTH }).slice(0, MAX_STACK_LENGTH)
      : undefined;
  const errorCode = normalizeOptionalTrimmed(record.code, 128);
  return { stack, errorCode };
}

export function formatArgForMessage(arg: unknown): string {
  if (arg instanceof Error) {
    const safeErr = redactSensitive(arg, { maxStringLength: MAX_MESSAGE_LENGTH }) as unknown as {
      name?: unknown;
      message?: unknown;
    };
    const name = typeof safeErr?.name === 'string' && safeErr.name ? safeErr.name : 'Error';
    const message = typeof safeErr?.message === 'string' ? safeErr.message : '';
    return message ? `${name}: ${message}` : name;
  }
  if (typeof arg === 'string') {
    return redactSensitive(arg, { maxStringLength: MAX_MESSAGE_LENGTH });
  }
  if (
    arg === null ||
    arg === undefined ||
    typeof arg === 'number' ||
    typeof arg === 'boolean' ||
    typeof arg === 'bigint'
  ) {
    return String(arg);
  }
  try {
    const safe = redactSensitive(arg, { maxStringLength: MAX_MESSAGE_LENGTH });
    const serialized = JSON.stringify(safe);
    return typeof serialized === 'string' ? serialized : String(safe);
  } catch {
    return '[Unserializable]';
  }
}

export function sanitizeHostDiagnosticEntry(
  input: Omit<HostDiagnosticLogEntry, 'ts' | 'clientSessionId'>,
  clientSessionId: string,
  context: ClientDiagnosticsContext,
  timestampMs: number,
): HostDiagnosticLogEntry {
  const level: HostDiagnosticLogLevel = VALID_LEVELS.has(input.level) ? input.level : 'info';
  const source: HostDiagnosticSource = VALID_SOURCES.has(input.source) ? input.source : 'client';
  const event = normalizeOptionalTrimmed(input.event, 128) ?? 'client.log';
  const message = redactSensitive(String(input.message ?? ''), {
    maxStringLength: MAX_MESSAGE_LENGTH,
  }).slice(0, MAX_MESSAGE_LENGTH);

  const entry: HostDiagnosticLogEntry = {
    ts: new Date(timestampMs).toISOString(),
    level,
    source,
    event,
    message,
    clientSessionId,
  };

  const requestId = normalizeOptionalTrimmed(input.requestId, 128);
  if (requestId) entry.requestId = requestId;

  const gameId = normalizeOptionalTrimmed(input.gameId ?? context.gameId, 64);
  if (gameId) entry.gameId = gameId;

  const roomCode = normalizeOptionalTrimmed(input.roomCode ?? context.roomCode, 16);
  if (roomCode) entry.roomCode = roomCode;

  const playerId = normalizeOptionalTrimmed(input.playerId, 64);
  if (playerId) entry.playerId = playerId;

  const errorCode = normalizeOptionalTrimmed(input.errorCode, 128);
  if (errorCode) entry.errorCode = errorCode;

  if (typeof input.stack === 'string' && input.stack.length > 0) {
    entry.stack = redactSensitive(input.stack, {
      maxStringLength: MAX_STACK_LENGTH,
    }).slice(0, MAX_STACK_LENGTH);
  }

  if (isPlainRecord(input.meta)) {
    const redactedMeta = redactSensitive(input.meta);
    if (isPlainRecord(redactedMeta)) {
      entry.meta = redactedMeta;
    }
  }

  return entry;
}

export function toUploadEntry(entry: HostDiagnosticLogEntry): ClientLogUploadEntry {
  const upload: ClientLogUploadEntry = {
    level: entry.level,
    source: entry.source === 'game' || entry.source === 'playtest' ? entry.source : 'client',
    event: entry.event,
    message: entry.message,
    ts: entry.ts,
  };
  if (entry.clientSessionId) upload.clientSessionId = entry.clientSessionId;
  if (entry.requestId) upload.requestId = entry.requestId;
  if (entry.gameId) upload.gameId = entry.gameId;
  if (entry.roomCode) upload.roomCode = entry.roomCode;
  if (entry.playerId) upload.playerId = entry.playerId;
  if (entry.errorCode) upload.errorCode = entry.errorCode;
  if (entry.stack) upload.stack = entry.stack;
  if (entry.meta) upload.meta = entry.meta;
  return upload;
}

function shrinkOversizedEntry(entry: ClientLogUploadEntry): ClientLogUploadEntry {
  return {
    level: entry.level,
    source: entry.source,
    event: entry.event.slice(0, 128),
    message: entry.message.slice(0, 1024),
    ts: entry.ts,
    ...(entry.clientSessionId ? { clientSessionId: entry.clientSessionId } : {}),
    ...(entry.gameId ? { gameId: entry.gameId } : {}),
    ...(entry.roomCode ? { roomCode: entry.roomCode } : {}),
    ...(entry.errorCode ? { errorCode: entry.errorCode } : {}),
    ...(entry.stack ? { stack: entry.stack.slice(0, 512) } : {}),
  };
}

export function buildUploadBatchPayload(
  clientSessionId: string,
  context: ClientDiagnosticsContext,
  queue: readonly ClientLogUploadEntry[],
  maxBatchSize: number,
): { serialized: string; consumedCount: number } {
  const buildEnvelope = (entries: ClientLogUploadEntry[]): ClientLogsUploadPayload => {
    const payload: ClientLogsUploadPayload = {
      clientSessionId,
      entries,
    };
    if (context.gameId) payload.gameId = context.gameId;
    if (context.roomCode) payload.roomCode = context.roomCode;
    return payload;
  };

  const chosen: ClientLogUploadEntry[] = [];
  const limit = Math.min(maxBatchSize, queue.length);
  for (let i = 0; i < limit; i += 1) {
    const candidate = queue[i]!;
    const nextEntries = [...chosen, candidate];
    const nextSerialized = JSON.stringify(buildEnvelope(nextEntries));
    if (measureUtf8Bytes(nextSerialized) > MAX_PAYLOAD_BYTES) {
      if (chosen.length === 0) {
        return {
          serialized: JSON.stringify(buildEnvelope([shrinkOversizedEntry(candidate)])),
          consumedCount: 1,
        };
      }
      break;
    }
    chosen.push(candidate);
  }

  return {
    serialized: JSON.stringify(buildEnvelope(chosen)),
    consumedCount: chosen.length,
  };
}
