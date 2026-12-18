import os from 'node:os';
import path from 'node:path';
import type { DiagnosticLogLevel } from '@factory/core';
import {
  DEFAULT_LOG_RETENTION_DAYS,
  DEFAULT_MAX_LOG_FILE_BYTES,
  JsonlLogger,
  type JsonlLoggerOptions,
} from './jsonl-logger.js';

export interface ServerLoggingResolutionInput {
  dbPath: string;
  logsDir?: string;
  disableFileLogs?: boolean;
  maxFileBytes?: number;
  retentionDays?: number;
  now?: () => Date;
  env?: NodeJS.ProcessEnv;
}

export function parseOptionalRetentionDays(rawValue: string | undefined): number | undefined {
  if (rawValue === undefined || rawValue.trim() === '') return undefined;
  const trimmed = rawValue.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new RangeError(`Invalid LOG_RETENTION_DAYS "${rawValue}"`);
  }
  return Number.parseInt(trimmed, 10);
}

/**
 * Resolves playtest scenario flag from explicit override or environment variables.
 */
export function resolvePlaytestScenariosEnabled(
  explicitFlag?: boolean,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (explicitFlag !== undefined) return explicitFlag;
  return env.ENABLE_PLAYTEST_SCENARIOS === '1' || env.NODE_ENV !== 'production';
}

/**
 * Resolves JsonlLogger options from explicit options, environment, and dbPath.
 */
export function resolveServerLoggerOptions(
  input: ServerLoggingResolutionInput,
): JsonlLoggerOptions {
  const env = input.env ?? process.env;
  const explicitDir = input.logsDir?.trim() || env.LOG_DIR?.trim();
  const isMemoryDb = input.dbPath === ':memory:';

  const logsDir = explicitDir
    ? path.resolve(explicitDir)
    : isMemoryDb
      ? path.join(os.tmpdir(), 'tabletop-game-factory-logs')
      : path.join(path.dirname(input.dbPath), 'logs');

  const disableFileLogs =
    input.disableFileLogs !== undefined
      ? input.disableFileLogs
      : isMemoryDb && !explicitDir;

  const retentionDays =
    input.retentionDays ??
    parseOptionalRetentionDays(env.LOG_RETENTION_DAYS) ??
    DEFAULT_LOG_RETENTION_DAYS;

  return {
    logsDir,
    disableFileLogs,
    maxFileBytes: input.maxFileBytes ?? DEFAULT_MAX_LOG_FILE_BYTES,
    retentionDays,
    now: input.now,
  };
}

export function logHttpApiRequest(
  logger: JsonlLogger | undefined,
  info: {
    requestId: string;
    method: string;
    pathname: string;
    statusCode: number;
    durationMs: number;
    errorCode?: string;
  },
): void {
  if (!logger) return;
  const level: DiagnosticLogLevel =
    info.statusCode >= 500 ? 'error' : info.statusCode >= 400 ? 'warn' : 'info';

  logger.logServer({
    level,
    event: 'http.request',
    message: `${info.method} ${info.pathname} -> ${info.statusCode}`,
    requestId: info.requestId,
    errorCode: info.errorCode,
    meta: {
      method: info.method,
      pathname: info.pathname,
      statusCode: info.statusCode,
      durationMs: info.durationMs,
    },
  });
}

export function logHttpUnhandledError(
  logger: JsonlLogger | undefined,
  info: {
    requestId: string;
    method: string;
    pathname: string;
    error: unknown;
  },
): void {
  if (!logger) return;
  const message = info.error instanceof Error ? info.error.message : String(info.error);
  const stack = info.error instanceof Error ? info.error.stack : undefined;
  logger.logServer({
    level: 'error',
    event: 'http.unhandled_error',
    message,
    requestId: info.requestId,
    errorCode: 'INTERNAL_ERROR',
    stack,
    meta: {
      method: info.method,
      pathname: info.pathname,
    },
  });
}

export function logAuthEvent(
  logger: JsonlLogger | undefined,
  info: {
    event: 'auth.register' | 'auth.login' | 'auth.logout' | 'auth.denied';
    requestId: string;
    level?: DiagnosticLogLevel;
    message: string;
    errorCode?: string;
    meta?: Record<string, unknown>;
  },
): void {
  if (!logger) return;
  logger.logServer({
    level: info.level ?? (info.event === 'auth.denied' ? 'warn' : 'info'),
    event: info.event,
    message: info.message,
    requestId: info.requestId,
    errorCode: info.errorCode,
    meta: info.meta,
  });
}

export function logLocalPacksEvent(
  logger: JsonlLogger | undefined,
  info: {
    event:
      | 'local_packs.import'
      | 'local_packs.activate'
      | 'local_packs.delete'
      | 'local_packs.error';
    requestId: string;
    level?: DiagnosticLogLevel;
    gameId?: string;
    errorCode?: string;
    message: string;
    meta?: Record<string, unknown>;
  },
): void {
  if (!logger) return;
  logger.logServer({
    level: info.level ?? (info.event === 'local_packs.error' ? 'warn' : 'info'),
    event: info.event,
    message: info.message,
    requestId: info.requestId,
    gameId: info.gameId,
    errorCode: info.errorCode,
    meta: info.meta,
  });
}

export function logModsEvent(
  logger: JsonlLogger | undefined,
  info: {
    event: 'mods.import' | 'mods.delete' | 'mods.rescan' | 'mods.error';
    requestId: string;
    level?: DiagnosticLogLevel;
    gameId?: string;
    errorCode?: string;
    message: string;
    meta?: Record<string, unknown>;
  },
): void {
  if (!logger) return;
  logger.logServer({
    level: info.level ?? (info.event === 'mods.error' ? 'warn' : 'info'),
    event: info.event,
    message: info.message,
    requestId: info.requestId,
    gameId: info.gameId,
    errorCode: info.errorCode,
    meta: info.meta,
  });
}

export function logWsEvent(
  logger: JsonlLogger | undefined,
  info: {
    event: 'ws.connect' | 'ws.disconnect' | 'ws.error';
    level?: DiagnosticLogLevel;
    message: string;
    roomCode?: string;
    playerId?: string;
    errorCode?: string;
    meta?: Record<string, unknown>;
  },
): void {
  if (!logger) return;
  logger.logServer({
    level: info.level ?? (info.event === 'ws.error' ? 'warn' : 'info'),
    event: info.event,
    message: info.message,
    roomCode: info.roomCode,
    playerId: info.playerId,
    errorCode: info.errorCode,
    meta: info.meta,
  });
}

export function logRoomEvent(
  logger: JsonlLogger | undefined,
  info: {
    event:
      | 'room.create'
      | 'room.select_game'
      | 'room.join'
      | 'room.reconnect'
      | 'room.start'
      | 'room.action'
      | 'room.action_rejected'
      | 'room.game_over';
    level?: DiagnosticLogLevel;
    message: string;
    roomCode: string;
    gameId?: string | null;
    playerId?: string;
    errorCode?: string;
    meta?: Record<string, unknown>;
  },
): void {
  if (!logger) return;
  logger.logServer({
    level: info.level ?? (info.event === 'room.action_rejected' ? 'warn' : 'info'),
    event: info.event,
    message: info.message,
    roomCode: info.roomCode,
    gameId: info.gameId ?? undefined,
    playerId: info.playerId,
    errorCode: info.errorCode,
    meta: info.meta,
  });
}
