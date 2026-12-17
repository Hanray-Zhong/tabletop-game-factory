import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import {
  HttpBodyError,
  isSameOriginRequest,
  readBodyWithLimit,
  sendJson,
  sendJsonError,
} from '../http-helpers.js';
import type { JsonlLogger } from './jsonl-logger.js';

export const MAX_CLIENT_LOGS_BODY_BYTES = 32 * 1024;
export const DEFAULT_CLIENT_LOG_WINDOW_MS = 60_000;
export const DEFAULT_CLIENT_LOG_MAX_REQUESTS = 60;
export const DEFAULT_CLIENT_LOG_MAX_ENTRIES = 300;

export interface ClientLogRateLimitOptions {
  windowMs?: number;
  maxRequests?: number;
  maxEntries?: number;
}

interface RateBucketRecord {
  ts: number;
  entries: number;
}

const ClientLogEntrySchema = z
  .object({
    level: z.enum(['debug', 'info', 'warn', 'error']),
    source: z.enum(['client', 'game', 'playtest']).optional(),
    event: z.string().trim().min(1).max(128),
    message: z.string().max(2048),
    ts: z.string().max(64).optional(),
    clientSessionId: z.string().trim().min(1).max(128).optional(),
    requestId: z.string().trim().min(1).max(128).optional(),
    gameId: z.string().trim().min(1).max(64).optional(),
    roomCode: z.string().trim().min(1).max(16).optional(),
    playerId: z.string().trim().min(1).max(64).optional(),
    errorCode: z.string().trim().min(1).max(128).optional(),
    stack: z.string().max(4096).optional(),
    meta: z.record(z.unknown()).optional(),
  })
  .strict();

const ClientLogsPayloadSchema = z
  .object({
    clientSessionId: z.string().trim().min(1).max(128),
    gameId: z.string().trim().min(1).max(64).optional(),
    roomCode: z.string().trim().min(1).max(16).optional(),
    entries: z.array(ClientLogEntrySchema).min(1).max(20),
  })
  .strict();

function normalizePositiveInt(raw: number | undefined, fallback: number): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 1) {
    return Math.floor(raw);
  }
  return fallback;
}

/**
 * Per-IP sliding-window rate limiter tracking both request count and entry volume.
 */
export class SlidingWindowClientLogLimiter {
  private readonly windowMs: number;
  private readonly maxRequests: number;
  private readonly maxEntries: number;
  private readonly nowMs: () => number;
  private readonly buckets = new Map<string, RateBucketRecord[]>();

  constructor(options: ClientLogRateLimitOptions = {}, nowMs: () => number = () => Date.now()) {
    this.windowMs = normalizePositiveInt(options.windowMs, DEFAULT_CLIENT_LOG_WINDOW_MS);
    this.maxRequests = normalizePositiveInt(options.maxRequests, DEFAULT_CLIENT_LOG_MAX_REQUESTS);
    this.maxEntries = normalizePositiveInt(options.maxEntries, DEFAULT_CLIENT_LOG_MAX_ENTRIES);
    this.nowMs = nowMs;
  }

  private getPrunedBucket(ip: string, now: number): RateBucketRecord[] {
    const cutoff = now - this.windowMs;
    const existing = this.buckets.get(ip);
    if (!existing) return [];
    const active = existing.filter((item) => item.ts > cutoff);
    if (active.length === 0) {
      this.buckets.delete(ip);
      return [];
    }
    if (active.length !== existing.length) {
      this.buckets.set(ip, active);
    }
    return active;
  }

  private sweepIfNeeded(now: number): void {
    if (this.buckets.size <= 1024) return;
    const cutoff = now - this.windowMs;
    for (const [ip, records] of this.buckets.entries()) {
      const active = records.filter((item) => item.ts > cutoff);
      if (active.length === 0) {
        this.buckets.delete(ip);
      } else if (active.length !== records.length) {
        this.buckets.set(ip, active);
      }
    }
  }

  hasRequestCapacity(ip: string): boolean {
    const now = this.nowMs();
    const bucket = this.getPrunedBucket(ip, now);
    return bucket.length < this.maxRequests;
  }

  tryConsume(ip: string, entryCount: number): boolean {
    const now = this.nowMs();
    this.sweepIfNeeded(now);
    const bucket = this.getPrunedBucket(ip, now);
    const currentEntries = bucket.reduce((sum, item) => sum + item.entries, 0);
    if (bucket.length + 1 > this.maxRequests || currentEntries + entryCount > this.maxEntries) {
      return false;
    }
    bucket.push({ ts: now, entries: entryCount });
    this.buckets.set(ip, bucket);
    return true;
  }
}

export interface ClientLogsRouteContext {
  logger?: JsonlLogger;
  resolveRemoteAddress: (req: IncomingMessage) => string | undefined;
  rateLimiter: SlidingWindowClientLogLimiter;
  requestId: string;
  now?: () => Date;
}

function parseJsonStrict(bytes: Uint8Array): unknown {
  if (bytes.byteLength === 0) {
    throw new HttpBodyError(400, 'INVALID_CLIENT_LOGS', 'Request body must be valid JSON');
  }
  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new HttpBodyError(400, 'INVALID_CLIENT_LOGS', 'Request body must be valid JSON');
  }
}

/**
 * Handles POST /api/client-logs with CSRF, 32 KiB limit, schema whitelist, IP rate limit, and server redaction.
 */
export async function handleClientLogsRoutes(
  segments: string[],
  req: IncomingMessage,
  res: ServerResponse,
  ctx: ClientLogsRouteContext,
): Promise<boolean> {
  if (segments[0] !== 'api' || segments[1] !== 'client-logs') {
    return false;
  }
  if (segments.length !== 2) {
    return false;
  }

  const method = (req.method ?? 'GET').toUpperCase();
  if (method !== 'POST') {
    sendJsonError(res, 405, 'METHOD_NOT_ALLOWED', 'Method Not Allowed');
    return true;
  }

  if (!isSameOriginRequest(req)) {
    sendJsonError(res, 403, 'FORBIDDEN_ORIGIN', 'Cross-origin request rejected');
    return true;
  }

  const clientIp = ctx.resolveRemoteAddress(req)?.trim() || 'unknown';
  if (!ctx.rateLimiter.hasRequestCapacity(clientIp)) {
    sendJsonError(res, 429, 'RATE_LIMITED', 'Client log rate limit exceeded');
    return true;
  }

  let rawBody: unknown;
  try {
    const bytes = await readBodyWithLimit(req, MAX_CLIENT_LOGS_BODY_BYTES);
    rawBody = parseJsonStrict(bytes);
  } catch (err) {
    if (err instanceof HttpBodyError) {
      if (err.status === 413) {
        res.setHeader('Connection', 'close');
      }
      sendJsonError(
        res,
        err.status,
        err.status === 413 ? 'PAYLOAD_TOO_LARGE' : 'INVALID_CLIENT_LOGS',
        err.message,
      );
      return true;
    }
    throw err;
  }

  const parsed = ClientLogsPayloadSchema.safeParse(rawBody);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const detail = issue ? `${issue.path.join('.') || 'body'}: ${issue.message}` : 'Invalid client logs payload';
    sendJsonError(res, 400, 'INVALID_CLIENT_LOGS', detail);
    return true;
  }

  const { clientSessionId, gameId, roomCode, entries } = parsed.data;
  if (!ctx.rateLimiter.tryConsume(clientIp, entries.length)) {
    sendJsonError(res, 429, 'RATE_LIMITED', 'Client log rate limit exceeded');
    return true;
  }

  const receivedAt = (ctx.now ? ctx.now() : new Date()).toISOString();
  for (const entry of entries) {
    const normalizedSource =
      entry.source === 'game' || entry.source === 'playtest' ? entry.source : 'client';
    const normalizedTs =
      typeof entry.ts === 'string' && Number.isFinite(Date.parse(entry.ts))
        ? entry.ts
        : receivedAt;
    const meta =
      entry.requestId && entry.requestId !== ctx.requestId
        ? { ...(entry.meta ?? {}), clientRequestId: entry.requestId }
        : entry.meta;

    ctx.logger?.logClient({
      ts: normalizedTs,
      receivedAt,
      level: entry.level,
      source: normalizedSource,
      event: entry.event,
      message: entry.message,
      clientSessionId,
      requestId: ctx.requestId,
      roomCode: entry.roomCode ?? roomCode,
      gameId: entry.gameId ?? gameId,
      playerId: entry.playerId,
      errorCode: entry.errorCode,
      stack: entry.stack,
      meta,
    });
  }

  sendJson(res, 202, {
    accepted: entries.length,
    requestId: ctx.requestId,
  });
  return true;
}
