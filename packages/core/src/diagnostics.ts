import { redactSensitive, type RedactOptions } from './diagnostics-redact.js';
import {
  exportReplaySnapshot,
  type ActivePackMeta,
  type ExportReplayInput,
  type ReplaySnapshot,
} from './replay.js';
import { sanitizePackMeta } from './replay-sanitize.js';
import type { GameAction } from './types.js';

export type DiagnosticLogLevel = 'debug' | 'info' | 'warn' | 'error';

export type DiagnosticSource = 'server' | 'client' | 'game' | 'playtest';

export interface DiagnosticLogEntry {
  ts: string;
  level: DiagnosticLogLevel;
  source: DiagnosticSource;
  event: string;
  message: string;
  clientSessionId?: string;
  requestId?: string;
  roomCode?: string;
  gameId?: string;
  playerId?: string;
  errorCode?: string;
  stack?: string;
  meta?: Record<string, unknown>;
}

export interface DiagnosticsBundleSummary {
  totalClientLogs: number;
  errorCount: number;
  warnCount: number;
}

export interface DiagnosticsBundle<TAction extends GameAction = GameAction> {
  schemaVersion: 1;
  exportedAt: string;
  clientSessionId: string;
  gameId: string;
  mode: 'solo' | 'online';
  roomCode: string | null;
  scenarioId: string | null;
  viewport: { width: number; height: number; dpr: number };
  activePackMeta: ActivePackMeta | null;
  replay: ReplaySnapshot<TAction> | null;
  clientLogs: DiagnosticLogEntry[];
  summary: DiagnosticsBundleSummary;
}

export interface ExportDiagnosticsBundleInput<TAction extends GameAction = GameAction> {
  exportedAt?: string;
  clientSessionId: string;
  gameId: string;
  mode: 'solo' | 'online';
  roomCode?: string | null;
  scenarioId?: string | null;
  viewport: { width: number; height: number; dpr: number };
  activePackMeta?: ActivePackMeta | null;
  replay?: ExportReplayInput<TAction> | ReplaySnapshot<TAction> | null;
  clientLogs: readonly DiagnosticLogEntry[];
  redactOptions?: RedactOptions;
}

const VALID_LEVELS = new Set<DiagnosticLogLevel>(['debug', 'info', 'warn', 'error']);
const VALID_SOURCES = new Set<DiagnosticSource>(['server', 'client', 'game', 'playtest']);

function toFiniteNonNegative(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
}

function sanitizeOptionalField(value: unknown, options?: RedactOptions): string | undefined {
  if (typeof value !== 'string' || value.length === 0) return undefined;
  return redactSensitive(value, options);
}

function sanitizeLogEntry(
  entry: unknown,
  options?: RedactOptions,
): DiagnosticLogEntry | null {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    return null;
  }
  const redacted = redactSensitive(entry, options) as Record<string, unknown>;
  if (!redacted || typeof redacted !== 'object' || Array.isArray(redacted)) {
    return null;
  }
  const rawLevel = redacted.level;
  const level: DiagnosticLogLevel =
    typeof rawLevel === 'string' && VALID_LEVELS.has(rawLevel as DiagnosticLogLevel)
      ? (rawLevel as DiagnosticLogLevel)
      : 'info';
  const rawSource = redacted.source;
  const source: DiagnosticSource =
    typeof rawSource === 'string' && VALID_SOURCES.has(rawSource as DiagnosticSource)
      ? (rawSource as DiagnosticSource)
      : 'client';

  const sanitized: DiagnosticLogEntry = {
    ts: typeof redacted.ts === 'string' ? redacted.ts : '',
    level,
    source,
    event: typeof redacted.event === 'string' ? redacted.event : '',
    message: typeof redacted.message === 'string' ? redacted.message : '',
  };

  const clientSessionId = sanitizeOptionalField(redacted.clientSessionId, options);
  if (clientSessionId !== undefined) sanitized.clientSessionId = clientSessionId;
  const requestId = sanitizeOptionalField(redacted.requestId, options);
  if (requestId !== undefined) sanitized.requestId = requestId;
  const roomCode = sanitizeOptionalField(redacted.roomCode, options);
  if (roomCode !== undefined) sanitized.roomCode = roomCode;
  const gameId = sanitizeOptionalField(redacted.gameId, options);
  if (gameId !== undefined) sanitized.gameId = gameId;
  const playerId = sanitizeOptionalField(redacted.playerId, options);
  if (playerId !== undefined) sanitized.playerId = playerId;
  const errorCode = sanitizeOptionalField(redacted.errorCode, options);
  if (errorCode !== undefined) sanitized.errorCode = errorCode;
  const stack = sanitizeOptionalField(redacted.stack, options);
  if (stack !== undefined) sanitized.stack = stack;

  if (
    redacted.meta &&
    typeof redacted.meta === 'object' &&
    !Array.isArray(redacted.meta)
  ) {
    sanitized.meta = redacted.meta as Record<string, unknown>;
  }

  return sanitized;
}

function sanitizeBundlePackMeta(
  meta: ActivePackMeta | null | undefined,
  options?: RedactOptions,
): ActivePackMeta | null {
  const whitelisted = sanitizePackMeta(meta);
  if (!whitelisted) return null;
  return {
    packId: redactSensitive(whitelisted.packId, options),
    renderMode: whitelisted.renderMode,
  };
}

/**
 * Exports a redacted, privacy-safe diagnostics bundle combining client logs,
 * environment metadata, and (in solo mode) a whitelisted ReplaySnapshot.
 */
export function exportDiagnosticsBundle<TAction extends GameAction = GameAction>(
  input: ExportDiagnosticsBundleInput<TAction>,
): DiagnosticsBundle<TAction> {
  if (input.mode !== 'solo' && input.mode !== 'online') {
    throw new TypeError(`Invalid diagnostics bundle mode: ${String(input.mode)}`);
  }

  const opts = input.redactOptions;
  const exportedAt = redactSensitive(
    typeof input.exportedAt === 'string' && input.exportedAt.length > 0
      ? input.exportedAt
      : new Date().toISOString(),
    opts,
  );
  const clientSessionId = redactSensitive(String(input.clientSessionId), opts);
  const gameId = redactSensitive(String(input.gameId), opts);
  const roomCode =
    typeof input.roomCode === 'string' && input.roomCode.length > 0
      ? redactSensitive(input.roomCode, opts)
      : null;
  const scenarioId =
    typeof input.scenarioId === 'string' && input.scenarioId.length > 0
      ? redactSensitive(input.scenarioId, opts)
      : null;

  const viewport = {
    width: toFiniteNonNegative(input.viewport?.width, 0),
    height: toFiniteNonNegative(input.viewport?.height, 0),
    dpr: toFiniteNonNegative(input.viewport?.dpr, 1),
  };

  const activePackMeta = sanitizeBundlePackMeta(input.activePackMeta, opts);
  let replay: ReplaySnapshot<TAction> | null = null;
  if (input.mode !== 'online' && input.replay) {
    const exportedReplay = exportReplaySnapshot(input.replay);
    replay = {
      ...exportedReplay,
      activePackMeta: sanitizeBundlePackMeta(exportedReplay.activePackMeta, opts),
    };
  }

  const rawLogs = Array.isArray(input.clientLogs) ? input.clientLogs : [];
  const clientLogs: DiagnosticLogEntry[] = [];
  for (const entry of rawLogs) {
    const sanitized = sanitizeLogEntry(entry, opts);
    if (sanitized !== null) {
      clientLogs.push(sanitized);
    }
  }

  let errorCount = 0;
  let warnCount = 0;
  for (const log of clientLogs) {
    if (log.level === 'error') errorCount += 1;
    else if (log.level === 'warn') warnCount += 1;
  }

  return {
    schemaVersion: 1,
    exportedAt,
    clientSessionId,
    gameId,
    mode: input.mode,
    roomCode,
    scenarioId,
    viewport,
    activePackMeta,
    replay,
    clientLogs,
    summary: {
      totalClientLogs: clientLogs.length,
      errorCount,
      warnCount,
    },
  };
}
