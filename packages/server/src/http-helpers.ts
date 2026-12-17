import type { IncomingMessage, ServerResponse } from 'node:http';

export const SESSION_COOKIE_NAME = 'tgp_session';
export const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;
export const MAX_JSON_BODY_BYTES = 64 * 1024;
export const MAX_TGP_BODY_BYTES = 25 * 1024 * 1024;

export class HttpBodyError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'HttpBodyError';
    this.status = status;
    this.code = code;
  }
}

const responseErrorCodes = new WeakMap<ServerResponse, string>();

export function markResponseErrorCode(res: ServerResponse, code: string): void {
  responseErrorCodes.set(res, code);
}

export function getResponseErrorCode(res: ServerResponse): string | undefined {
  return responseErrorCodes.get(res);
}

export function sendJson(
  res: ServerResponse,
  statusCode: number,
  body: unknown,
  extraHeaders?: Record<string, string | string[]>,
): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...(extraHeaders ?? {}),
  });
  res.end(payload);
}

export function sendJsonError(
  res: ServerResponse,
  statusCode: number,
  code: string,
  message: string,
): void {
  markResponseErrorCode(res, code);
  sendJson(res, statusCode, { code, message });
}

/**
 * Checks strictly whether a socket remoteAddress belongs to the local loopback interface.
 */
export function isLoopbackAddress(remoteAddress: string | undefined): boolean {
  if (!remoteAddress) return false;
  const normalized = remoteAddress.trim().toLowerCase();
  return (
    normalized === '127.0.0.1' ||
    normalized === '::1' ||
    normalized === '::ffff:127.0.0.1'
  );
}

/**
 * Enforces Same-Origin policy on write requests whenever an Origin header is supplied.
 */
export function isSameOriginRequest(req: IncomingMessage): boolean {
  const rawOrigin = req.headers.origin;
  if (rawOrigin === undefined) return true;
  if (Array.isArray(rawOrigin) || rawOrigin.trim() === '' || rawOrigin === 'null') {
    return false;
  }
  const rawHost = req.headers.host;
  if (!rawHost || Array.isArray(rawHost) || rawHost.trim() === '') {
    return false;
  }
  try {
    const parsedOrigin = new URL(rawOrigin);
    return parsedOrigin.host.toLowerCase() === rawHost.trim().toLowerCase();
  } catch {
    return false;
  }
}

export function extractSessionToken(req: IncomingMessage): string | null {
  const rawCookie = req.headers.cookie;
  if (!rawCookie) return null;
  const parts = rawCookie.split(';');
  for (const part of parts) {
    const eqIndex = part.indexOf('=');
    if (eqIndex <= 0) continue;
    const name = part.slice(0, eqIndex).trim();
    if (name !== SESSION_COOKIE_NAME) continue;
    const rawValue = part.slice(eqIndex + 1).trim();
    if (!rawValue) return null;
    try {
      return decodeURIComponent(rawValue);
    } catch {
      return null;
    }
  }
  return null;
}

export function buildSessionCookieHeader(token: string): string {
  return `${SESSION_COOKIE_NAME}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_MAX_AGE_SECONDS}`;
}

export function buildClearedSessionCookieHeader(): string {
  return `${SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT`;
}

export async function readRawBody(req: IncomingMessage, maxBytes: number): Promise<Uint8Array> {
  const declaredLengthHeader = req.headers['content-length'];
  if (typeof declaredLengthHeader === 'string' && /^\d+$/.test(declaredLengthHeader.trim())) {
    const declaredLength = Number.parseInt(declaredLengthHeader.trim(), 10);
    if (declaredLength > maxBytes) {
      throw new HttpBodyError(413, 'PAYLOAD_TOO_LARGE', `Payload exceeds ${maxBytes} bytes limit`);
    }
  }

  const chunks: Buffer[] = [];
  let totalBytes = 0;

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.byteLength;
    if (totalBytes > maxBytes) {
      throw new HttpBodyError(413, 'PAYLOAD_TOO_LARGE', `Payload exceeds ${maxBytes} bytes limit`);
    }
    chunks.push(buf);
  }

  const combined = Buffer.concat(chunks, totalBytes);
  return new Uint8Array(combined.buffer, combined.byteOffset, combined.byteLength);
}

export async function readBodyWithLimit(
  req: IncomingMessage,
  maxBytes: number,
): Promise<Uint8Array> {
  return readRawBody(req, maxBytes);
}

export async function readJsonBody(
  req: IncomingMessage,
  maxBytes = MAX_JSON_BODY_BYTES,
): Promise<unknown> {
  const bytes = await readRawBody(req, maxBytes);
  if (bytes.byteLength === 0) {
    throw new HttpBodyError(400, 'INVALID_JSON', 'Request body must be valid JSON');
  }
  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new HttpBodyError(400, 'INVALID_JSON', 'Request body must be valid JSON');
  }
}

export interface ParsedRawRoute {
  segments: string[];
  searchParams: URLSearchParams;
}

/**
 * Splits and decodes path segments BEFORE any URL dot-segment normalization can collapse `..`.
 */
export function parseRawApiRoute(rawUrl: string | undefined): ParsedRawRoute | null {
  const urlStr = rawUrl ?? '/';
  const queryIndex = urlStr.indexOf('?');
  const rawPath = queryIndex >= 0 ? urlStr.slice(0, queryIndex) : urlStr;
  const rawQuery = queryIndex >= 0 ? urlStr.slice(queryIndex + 1) : '';

  const rawSegments = rawPath.split('/');
  const leadingSegments = rawSegments[0] === '' ? rawSegments.slice(1) : rawSegments;
  if (leadingSegments.length > 1 && leadingSegments[leadingSegments.length - 1] === '') {
    leadingSegments.pop();
  }

  const decodedSegments: string[] = [];
  for (const seg of leadingSegments) {
    try {
      decodedSegments.push(decodeURIComponent(seg));
    } catch {
      return null;
    }
  }

  return {
    segments: decodedSegments,
    searchParams: new URLSearchParams(rawQuery),
  };
}
