export interface RedactOptions {
  maxDepth?: number;
  maxArrayLength?: number;
  maxStringLength?: number;
  redactHiddenInfo?: boolean;
}

interface NormalizedRedactOptions {
  maxDepth: number;
  maxArrayLength: number;
  maxStringLength: number;
  redactHiddenInfo: boolean;
}

const DEFAULT_MAX_DEPTH = 6;
const DEFAULT_MAX_ARRAY_LENGTH = 32;
const DEFAULT_MAX_STRING_LENGTH = 2048;

const REDACTED_VALUE = '[REDACTED]';
const REDACTED_HIDDEN_INFO_VALUE = '[REDACTED_HIDDEN_INFO]';
const REDACTED_DATA_URI_VALUE = '[REDACTED_DATA_URI]';
const REDACTED_BINARY_VALUE = '[REDACTED_BINARY]';
const CIRCULAR_VALUE = '[CIRCULAR]';
const MAX_DEPTH_VALUE = '[MAX_DEPTH]';
const TRUNCATED_SUFFIX = '...[TRUNCATED]';

const SECRET_EXACT = new Set([
  'password',
  'passwordhash',
  'passwd',
  'passphrase',
  'salt',
  'cookie',
  'cookies',
  'setcookie',
  'authorization',
  'proxyauthorization',
  'token',
  'tgfsession',
  'secret',
  'secrets',
  'apikey',
  'privatekey',
  'credentials',
]);

const SECRET_SEGMENTS = new Set([
  'password',
  'passwd',
  'passphrase',
  'salt',
  'cookie',
  'cookies',
  'authorization',
  'token',
  'secret',
  'secrets',
]);

const HIDDEN_INFO_EXACT = new Set([
  'hand',
  'hands',
  'deck',
  'decks',
  'hiddencards',
  'opponenthand',
  'opponenthands',
  'playerhand',
  'playerhands',
  'viewerhand',
  'viewerhands',
  'hiddendeck',
  'hiddenhand',
]);

const HIDDEN_TERMINAL_SEGMENTS = new Set(['hand', 'hands', 'deck', 'decks']);

const DATA_OR_BLOB_URI_RE =
  /\b(?:data:(?:image|application)\/[a-z0-9.+_-]+(?:;[a-z0-9=.+_-]+)*,[^\s"'`)]*|data:[a-z0-9.+_-]+\/[a-z0-9.+_-]+;base64,[^\s"'`)]*|blob:https?:[^\s"'`<>)]+|blob:null\/[^\s"'`<>)]+)/gi;

const INLINE_BEARER_RE = /\bBearer\s+[^\s"',;]+/gi;

const INLINE_KV_SECRET_RE =
  /\b(tgf_session|seatToken|sessionToken|accessToken|refreshToken|apiKey|password|secret|token)\s*=\s*[^\s;,&"']+/gi;

const INLINE_JSON_SECRET_RE =
  /("(?:password|passwordHash|salt|cookie|set-cookie|authorization|token|seatToken|sessionToken|tgf_session|secret|apiKey)"\s*:\s*)"[^"]*"/gi;

const WIN_HOME_TRAILING_RE = /[A-Za-z]:\\Users\\[^\\\s"'`<>:)]+\\/g;
const WIN_HOME_BARE_RE = /[A-Za-z]:\\Users\\[^\\\s"'`<>:)]+/g;
const WIN_FWD_HOME_TRAILING_RE = /[A-Za-z]:\/Users\/[^/\s"'`<>:)]+\//g;
const WIN_FWD_HOME_BARE_RE = /[A-Za-z]:\/Users\/[^/\s"'`<>:)]+/g;
const POSIX_HOME_TRAILING_RE = /(?:\/(?:Users|home))\/[^/\s"'`<>:)]+\//g;
const POSIX_HOME_BARE_RE = /(?:\/(?:Users|home))\/[^/\s"'`<>:)]+/g;

function normalizeOptions(options?: RedactOptions): NormalizedRedactOptions {
  return {
    maxDepth:
      typeof options?.maxDepth === 'number' && options.maxDepth >= 0
        ? Math.floor(options.maxDepth)
        : DEFAULT_MAX_DEPTH,
    maxArrayLength:
      typeof options?.maxArrayLength === 'number' && options.maxArrayLength >= 0
        ? Math.floor(options.maxArrayLength)
        : DEFAULT_MAX_ARRAY_LENGTH,
    maxStringLength:
      typeof options?.maxStringLength === 'number' && options.maxStringLength >= 0
        ? Math.floor(options.maxStringLength)
        : DEFAULT_MAX_STRING_LENGTH,
    redactHiddenInfo: options?.redactHiddenInfo ?? true,
  };
}

function splitKeySegments(key: string): string[] {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[^a-zA-Z0-9]+/)
    .filter((segment) => segment.length > 0)
    .map((segment) => segment.toLowerCase());
}

function classifyKey(key: string, redactHiddenInfo: boolean): 'secret' | 'hidden' | 'safe' {
  const segments = splitKeySegments(key);
  if (segments.length === 0) return 'safe';

  const compact = segments.join('');
  if (SECRET_EXACT.has(compact) || segments.some((seg) => SECRET_SEGMENTS.has(seg))) {
    return 'secret';
  }
  for (let i = 0; i < segments.length - 1; i += 1) {
    const pair = `${segments[i]}${segments[i + 1]}`;
    if (pair === 'apikey' || pair === 'privatekey' || pair === 'tgfsession') {
      return 'secret';
    }
  }

  if (redactHiddenInfo) {
    if (HIDDEN_INFO_EXACT.has(compact)) {
      return 'hidden';
    }
    const lastSegment = segments[segments.length - 1];
    if (lastSegment && HIDDEN_TERMINAL_SEGMENTS.has(lastSegment)) {
      return 'hidden';
    }
    if (
      segments.includes('hidden') &&
      (segments.includes('cards') || segments.includes('card'))
    ) {
      return 'hidden';
    }
  }

  return 'safe';
}

function scrubString(raw: string, maxStringLength: number): string {
  let scrubbed = raw
    .replace(DATA_OR_BLOB_URI_RE, REDACTED_DATA_URI_VALUE)
    .replace(INLINE_BEARER_RE, `Bearer ${REDACTED_VALUE}`)
    .replace(INLINE_KV_SECRET_RE, `$1=${REDACTED_VALUE}`)
    .replace(INLINE_JSON_SECRET_RE, `$1"${REDACTED_VALUE}"`)
    .replace(WIN_HOME_TRAILING_RE, '<HOME>/')
    .replace(WIN_HOME_BARE_RE, '<HOME>')
    .replace(WIN_FWD_HOME_TRAILING_RE, '<HOME>/')
    .replace(WIN_FWD_HOME_BARE_RE, '<HOME>')
    .replace(POSIX_HOME_TRAILING_RE, '<HOME>/')
    .replace(POSIX_HOME_BARE_RE, '<HOME>');

  if (scrubbed.length > maxStringLength) {
    if (maxStringLength <= TRUNCATED_SUFFIX.length) {
      scrubbed = scrubbed.slice(0, maxStringLength);
    } else {
      scrubbed = `${scrubbed.slice(0, maxStringLength - TRUNCATED_SUFFIX.length)}${TRUNCATED_SUFFIX}`;
    }
  }
  return scrubbed;
}

function defineSafeProp(target: Record<string, unknown>, key: string, value: unknown): void {
  if (key === '__proto__') return;
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function assignRedactedProperty(
  target: Record<string, unknown>,
  key: string,
  rawVal: unknown,
  depth: number,
  seen: WeakSet<object>,
  opts: NormalizedRedactOptions,
): void {
  if (rawVal === undefined || typeof rawVal === 'function' || typeof rawVal === 'symbol') {
    return;
  }
  const kind = classifyKey(key, opts.redactHiddenInfo);
  if (kind === 'secret') {
    defineSafeProp(target, key, REDACTED_VALUE);
    return;
  }
  if (kind === 'hidden') {
    defineSafeProp(target, key, REDACTED_HIDDEN_INFO_VALUE);
    return;
  }
  const redacted = redactNode(rawVal, depth, seen, opts);
  if (redacted !== undefined) {
    defineSafeProp(target, key, redacted);
  }
}

function redactError(
  err: Error,
  depth: number,
  seen: WeakSet<object>,
  opts: NormalizedRedactOptions,
): Record<string, unknown> {
  const out: Record<string, unknown> = {
    name: scrubString(err.name || 'Error', opts.maxStringLength),
    message: scrubString(err.message || '', opts.maxStringLength),
  };
  if (typeof err.stack === 'string') {
    out.stack = scrubString(err.stack, opts.maxStringLength);
  }
  const errRecord = err as unknown as Record<string, unknown>;
  if ('code' in errRecord && errRecord.code !== undefined) {
    assignRedactedProperty(out, 'code', errRecord.code, depth + 1, seen, opts);
  }
  if ('cause' in errRecord && errRecord.cause !== undefined) {
    assignRedactedProperty(out, 'cause', errRecord.cause, depth + 1, seen, opts);
  }
  for (const [key, val] of Object.entries(errRecord)) {
    if (key === 'name' || key === 'message' || key === 'stack' || key === 'code' || key === 'cause') {
      continue;
    }
    assignRedactedProperty(out, key, val, depth + 1, seen, opts);
  }
  return out;
}

function redactNode(
  value: unknown,
  depth: number,
  seen: WeakSet<object>,
  opts: NormalizedRedactOptions,
): unknown {
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'bigint') return String(value);
  if (value === undefined || typeof value === 'function' || typeof value === 'symbol') {
    return undefined;
  }

  if (depth > opts.maxDepth) {
    return MAX_DEPTH_VALUE;
  }

  if (typeof value === 'string') {
    return scrubString(value, opts.maxStringLength);
  }

  if (typeof value !== 'object') {
    return undefined;
  }

  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? 'Invalid Date' : value.toISOString();
  }
  if (value instanceof RegExp) {
    return scrubString(value.toString(), opts.maxStringLength);
  }
  if (typeof URL !== 'undefined' && value instanceof URL) {
    return scrubString(value.toString(), opts.maxStringLength);
  }
  if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
    return REDACTED_BINARY_VALUE;
  }

  if (seen.has(value)) {
    return CIRCULAR_VALUE;
  }

  seen.add(value);
  try {
    if (value instanceof Error) {
      return redactError(value, depth, seen, opts);
    }
    if (Array.isArray(value)) {
      const limit = Math.min(value.length, opts.maxArrayLength);
      const out: unknown[] = [];
      for (let i = 0; i < limit; i += 1) {
        const redactedItem = redactNode(value[i], depth + 1, seen, opts);
        out.push(redactedItem === undefined ? null : redactedItem);
      }
      return out;
    }
    if (value instanceof Set) {
      const items = Array.from(value);
      const limit = Math.min(items.length, opts.maxArrayLength);
      const out: unknown[] = [];
      for (let i = 0; i < limit; i += 1) {
        const redactedItem = redactNode(items[i], depth + 1, seen, opts);
        out.push(redactedItem === undefined ? null : redactedItem);
      }
      return out;
    }
    if (value instanceof Map) {
      const out: Record<string, unknown> = {};
      let count = 0;
      for (const [k, v] of value.entries()) {
        if (count >= opts.maxArrayLength) break;
        const keyStr = typeof k === 'string' ? k : String(k);
        assignRedactedProperty(out, keyStr, v, depth + 1, seen, opts);
        count += 1;
      }
      return out;
    }

    const out: Record<string, unknown> = {};
    for (const [key, rawVal] of Object.entries(value as Record<string, unknown>)) {
      assignRedactedProperty(out, key, rawVal, depth + 1, seen, opts);
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

/**
 * Recursively clones and redacts secrets, hidden gameplay info, data/blob URIs,
 * and OS home directory paths without mutating the input value.
 */
export function redactSensitive<T>(value: T, options?: RedactOptions): T {
  const normalized = normalizeOptions(options);
  return redactNode(value, 0, new WeakSet<object>(), normalized) as T;
}
