import fs from 'node:fs';
import path from 'node:path';
import {
  redactSensitive,
  type DiagnosticLogEntry,
  type DiagnosticLogLevel,
  type DiagnosticSource,
} from '@factory/core';

export const DEFAULT_MAX_LOG_FILE_BYTES = 10 * 1024 * 1024;
export const DEFAULT_LOG_RETENTION_DAYS = 14;

const MS_PER_DAY = 86_400_000;
const LOG_FILENAME_RE = /^(server|client)-(\d{4})-(\d{2})-(\d{2})(?:\.(\d+))?\.jsonl$/;

export type LogStreamName = 'server' | 'client';

export interface JsonlLoggerOptions {
  logsDir: string;
  disableFileLogs?: boolean;
  maxFileBytes?: number;
  retentionDays?: number;
  now?: () => Date;
  onWriteError?: (err: unknown) => void;
}

export interface LogEntryInput {
  ts?: string;
  receivedAt?: string;
  level: DiagnosticLogLevel;
  source?: DiagnosticSource;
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

interface ActiveShardState {
  index: number;
  bytes: number;
}

interface PersistedLogRecord extends DiagnosticLogEntry {
  receivedAt?: string;
}

function formatUtcDate(date: Date): string {
  const year = String(date.getUTCFullYear()).padStart(4, '0');
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function parseUtcDateFilenameMs(yearStr: string, monthStr: string, dayStr: string): number | null {
  const year = Number.parseInt(yearStr, 10);
  const month = Number.parseInt(monthStr, 10);
  const day = Number.parseInt(dayStr, 10);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const candidate = new Date(Date.UTC(year, month - 1, day));
  if (
    candidate.getUTCFullYear() !== year ||
    candidate.getUTCMonth() !== month - 1 ||
    candidate.getUTCDate() !== day
  ) {
    return null;
  }
  return candidate.getTime();
}

function formatShardPath(
  logsDir: string,
  stream: LogStreamName,
  dateKey: string,
  index: number,
): string {
  const filename =
    index === 0 ? `${stream}-${dateKey}.jsonl` : `${stream}-${dateKey}.${index}.jsonl`;
  return path.join(logsDir, filename);
}

function normalizeLevel(level: unknown): DiagnosticLogLevel {
  return level === 'debug' || level === 'info' || level === 'warn' || level === 'error'
    ? level
    : 'info';
}

function normalizeMaxFileBytes(raw: number | undefined): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return Math.max(1, Math.floor(raw));
  }
  return DEFAULT_MAX_LOG_FILE_BYTES;
}

function normalizeRetentionDays(raw: number | undefined): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
    return Math.floor(raw);
  }
  return DEFAULT_LOG_RETENTION_DAYS;
}

function buildPersistedRecord(
  stream: LogStreamName,
  entry: LogEntryInput,
  nowIso: string,
): PersistedLogRecord {
  const source: DiagnosticSource =
    entry.source ?? (stream === 'server' ? 'server' : 'client');
  const record: PersistedLogRecord = {
    ts: typeof entry.ts === 'string' && entry.ts.trim() !== '' ? entry.ts : nowIso,
    level: normalizeLevel(entry.level),
    source,
    event: String(entry.event),
    message: String(entry.message),
  };

  if (entry.receivedAt) record.receivedAt = entry.receivedAt;
  if (entry.clientSessionId) record.clientSessionId = entry.clientSessionId;
  if (entry.requestId) record.requestId = entry.requestId;
  if (entry.roomCode) record.roomCode = entry.roomCode;
  if (entry.gameId) record.gameId = entry.gameId;
  if (entry.playerId) record.playerId = entry.playerId;
  if (entry.errorCode) record.errorCode = entry.errorCode;
  if (entry.stack) record.stack = entry.stack;
  if (entry.meta && Object.keys(entry.meta).length > 0) {
    record.meta = entry.meta;
  }
  return record;
}

/**
 * Zero-dependency daily UTC rotating JSONL logger with automatic redaction and retention pruning.
 */
export class JsonlLogger {
  private readonly logsDir: string;
  private readonly disabled: boolean;
  private readonly maxFileBytes: number;
  private readonly retentionDays: number;
  private readonly now: () => Date;
  private readonly onWriteError: (err: unknown) => void;
  private readonly shards = new Map<string, ActiveShardState>();

  private dirReady = false;
  private lastPurgeDateKey: string | null = null;
  private closed = false;

  constructor(options: JsonlLoggerOptions) {
    this.logsDir = path.resolve(options.logsDir);
    this.disabled = options.disableFileLogs === true;
    this.maxFileBytes = normalizeMaxFileBytes(options.maxFileBytes);
    this.retentionDays = normalizeRetentionDays(options.retentionDays);
    this.now = options.now ?? (() => new Date());
    this.onWriteError =
      options.onWriteError ??
      ((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        process.stderr.write(`[JsonlLogger] write failed: ${msg}\n`);
      });

    if (!this.disabled) {
      const startupNow = this.now();
      this.ensureDirectory();
      this.purgeExpiredFiles(startupNow);
      this.lastPurgeDateKey = formatUtcDate(startupNow);
    }
  }

  getLogsDir(): string {
    return this.logsDir;
  }

  logServer(entry: LogEntryInput): void {
    this.writeEntry('server', entry);
  }

  logClient(entry: LogEntryInput): void {
    this.writeEntry('client', entry);
  }

  async flush(): Promise<void> {
    // Writes complete synchronously per entry so external readers observe lines immediately.
  }

  async close(): Promise<void> {
    this.closed = true;
    this.shards.clear();
  }

  private ensureDirectory(): boolean {
    if (this.dirReady) return true;
    try {
      fs.mkdirSync(this.logsDir, { recursive: true });
      this.dirReady = true;
      return true;
    } catch (err) {
      this.onWriteError(err);
      return false;
    }
  }

  private purgeExpiredFiles(nowDate: Date): void {
    if (!this.ensureDirectory()) return;
    try {
      const todayUtcMs = Date.UTC(
        nowDate.getUTCFullYear(),
        nowDate.getUTCMonth(),
        nowDate.getUTCDate(),
      );
      const cutoffMs = todayUtcMs - this.retentionDays * MS_PER_DAY;
      const entries = fs.readdirSync(this.logsDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const match = LOG_FILENAME_RE.exec(entry.name);
        if (!match) continue;
        const fileDayMs = parseUtcDateFilenameMs(match[2] ?? '', match[3] ?? '', match[4] ?? '');
        if (fileDayMs === null || fileDayMs >= cutoffMs) continue;
        fs.rmSync(path.join(this.logsDir, entry.name), { force: true });
      }
    } catch (err) {
      this.onWriteError(err);
    }
  }

  private discoverShard(stream: LogStreamName, dateKey: string): ActiveShardState {
    const cacheKey = `${stream}:${dateKey}`;
    const existing = this.shards.get(cacheKey);
    if (existing) return existing;

    let maxIndex = -1;
    try {
      const prefix = `${stream}-${dateKey}`;
      const entries = fs.readdirSync(this.logsDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.startsWith(prefix)) continue;
        const match = LOG_FILENAME_RE.exec(entry.name);
        if (!match || match[1] !== stream) continue;
        const entryDate = `${match[2]}-${match[3]}-${match[4]}`;
        if (entryDate !== dateKey) continue;
        const index = match[5] ? Number.parseInt(match[5], 10) : 0;
        if (Number.isFinite(index) && index > maxIndex) {
          maxIndex = index;
        }
      }
    } catch {
      maxIndex = -1;
    }

    let state: ActiveShardState;
    if (maxIndex < 0) {
      state = { index: 0, bytes: 0 };
    } else {
      const activePath = formatShardPath(this.logsDir, stream, dateKey, maxIndex);
      let size = 0;
      try {
        size = fs.statSync(activePath).size;
      } catch {
        size = 0;
      }
      state = { index: maxIndex, bytes: size };
    }

    this.shards.set(cacheKey, state);
    return state;
  }

  private evictOldShards(currentDateKey: string): void {
    const suffix = `:${currentDateKey}`;
    for (const key of this.shards.keys()) {
      if (!key.endsWith(suffix)) {
        this.shards.delete(key);
      }
    }
  }

  private writeEntry(stream: LogStreamName, entry: LogEntryInput): void {
    if (this.disabled || this.closed) return;
    try {
      const nowDate = this.now();
      const dateKey = formatUtcDate(nowDate);
      if (this.lastPurgeDateKey !== dateKey) {
        this.lastPurgeDateKey = dateKey;
        this.evictOldShards(dateKey);
        this.purgeExpiredFiles(nowDate);
      }

      if (!this.ensureDirectory()) return;

      const rawRecord = buildPersistedRecord(stream, entry, nowDate.toISOString());
      const redacted = redactSensitive(rawRecord);
      const line = `${JSON.stringify(redacted)}\n`;
      const lineBytes = Buffer.byteLength(line, 'utf8');

      const shard = this.discoverShard(stream, dateKey);
      if (shard.bytes > 0 && shard.bytes + lineBytes > this.maxFileBytes) {
        shard.index += 1;
        shard.bytes = 0;
      }

      const targetPath = formatShardPath(this.logsDir, stream, dateKey, shard.index);
      fs.appendFileSync(targetPath, line, 'utf8');
      shard.bytes += lineBytes;
    } catch (err) {
      this.dirReady = false;
      this.onWriteError(err);
    }
  }
}
