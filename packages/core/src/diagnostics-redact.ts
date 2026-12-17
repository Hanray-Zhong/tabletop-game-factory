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
  'credential',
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
  'secret',
  'secrets',
  'credential',
  'credentials',
]);

const TOKEN_SECRET_QUALIFIERS = new Set([
  'hash',
  'secret',
  'value',
  'key',
  'raw',
  'digest',
  'cookie',
  'auth',
  'bearer',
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

const URL_CREDENTIALS_RE = /\b([a-z][a-z0-9+.-]*:\/\/)([^/\s:@"'`<>]+):([^/\s@"'`<>]*)@/gi;

const INLINE_BEARER_RE = /\bBearer\s+[^\s"',;]+/gi;

const INLINE_KV_SECRET_KEYS =
  'passwordHash|password_hash|password|passwd|passphrase|salt|set-cookie|setCookie|cookie|tgf_session|tgfSession|authorization|seatToken|seat_token|sessionToken|session_token|accessToken|access_token|refreshToken|refresh_token|authToken|auth_token|csrfToken|csrf_token|idToken|id_token|clientSecret|client_secret|apiKey|api_key|privateKey|private_key|secret|token';

const INLINE_KV_SECRET_RE = new RegExp(
  `\\b(${INLINE_KV_SECRET_KEYS})\\s*=\\s*(?!Bearer\\s+\\[REDACTED\\])("(?:\\\\.|[^"\\\\])*"|'(?:\\\\.|[^'\\\\])*'|[^\\s;,&"']+)`,
  'gi',
);

const INLINE_JSON_SECRET_KEYS =
  'passwordHash|password_hash|password|passwd|passphrase|salt|set-cookie|setCookie|cookies|cookie|proxy-authorization|authorization|tgf_session|tgfSession|sessionToken|session_token|seatToken|seat_token|accessToken|access_token|refreshToken|refresh_token|authToken|auth_token|csrfToken|csrf_token|idToken|id_token|x-auth-token|x-api-key|apiKey|api_key|privateKey|private_key|clientSecret|client_secret|secrets|secret|credentials|credential|token';

const INLINE_JSON_SECRET_RE = new RegExp(
  `("(?:${INLINE_JSON_SECRET_KEYS})"\\s*:\\s*)"(?:\\\\.|[^"\\\\])*"`,
  'gi',
);

const INLINE_ESCAPED_JSON_SECRET_RE = new RegExp(
  `(\\\\"(?:${INLINE_JSON_SECRET_KEYS})\\\\"\\s*:\\s*)\\\\"(?:\\\\\\\\|[^"\\\\])*\\\\"`,
  'gi',
);

const WIN_HOME_TRAILING_RE = /[A-Za-z]:\\{1,2}Users\\{1,2}[^\\\s"'`<>:)]+\\{1,2}/g;
const WIN_HOME_BARE_RE = /[A-Za-z]:\\{1,2}Users\\{1,2}[^\\\s"'`<>:)]+/g;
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
  const lastSegment = segments[segments.length - 1];
  if (
    lastSegment === 'token' ||
    (segments.includes('token') && segments.some((seg) => TOKEN_SECRET_QUALIFIERS.has(seg)))
  ) {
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

function truncateString(text: string, maxStringLength: number): string {
  if (text.length <= maxStringLength) return text;
  if (maxStringLength <= TRUNCATED_SUFFIX.length) {
    return text.slice(0, maxStringLength);
  }
  return `${text.slice(0, maxStringLength - TRUNCATED_SUFFIX.length)}${TRUNCATED_SUFFIX}`;
}

function scrubString(raw: string, maxStringLength: number): string {
  const scrubbed = raw
    .replace(DATA_OR_BLOB_URI_RE, REDACTED_DATA_URI_VALUE)
    .replace(URL_CREDENTIALS_RE, `$1${REDACTED_VALUE}:${REDACTED_VALUE}@`)
    .replace(INLINE_BEARER_RE, `Bearer ${REDACTED_VALUE}`)
    .replace(INLINE_KV_SECRET_RE, `$1=${REDACTED_VALUE}`)
    .replace(INLINE_JSON_SECRET_RE, `$1"${REDACTED_VALUE}"`)
    .replace(INLINE_ESCAPED_JSON_SECRET_RE, `$1\\"${REDACTED_VALUE}\\"`)
    .replace(WIN_HOME_TRAILING_RE, '<HOME>/')
    .replace(WIN_HOME_BARE_RE, '<HOME>')
    .replace(WIN_FWD_HOME_TRAILING_RE, '<HOME>/')
    .replace(WIN_FWD_HOME_BARE_RE, '<HOME>')
    .replace(POSIX_HOME_TRAILING_RE, '<HOME>/')
    .replace(POSIX_HOME_BARE_RE, '<HOME>');

  return truncateString(scrubbed, maxStringLength);
}

function scrubUrlObject(value: URL, opts: NormalizedRedactOptions): string {
  const cloned = new URL(value.toString());
  const hasCredentials = cloned.username.length > 0 || cloned.password.length > 0;
  cloned.username = '';
  cloned.password = '';

  if (!cloned.host) {
    return scrubString(cloned.toString(), opts.maxStringLength);
  }

  const queryParts: string[] = [];
  for (const [k, v] of cloned.searchParams.entries()) {
    const kind = classifyKey(k, opts.redactHiddenInfo);
    const safeKey = encodeURIComponent(k);
    if (kind === 'secret') {
      queryParts.push(`${safeKey}=${REDACTED_VALUE}`);
    } else if (kind === 'hidden') {
      queryParts.push(`${safeKey}=${REDACTED_HIDDEN_INFO_VALUE}`);
    } else {
      queryParts.push(`${safeKey}=${encodeURIComponent(scrubString(v, opts.maxStringLength))}`);
    }
  }

  let decodedPath = cloned.pathname;
  try {
    decodedPath = decodeURIComponent(cloned.pathname);
  } catch {
    decodedPath = cloned.pathname;
  }
  const rawPath = scrubString(decodedPath, opts.maxStringLength);
  const safePath = rawPath.startsWith('/') || rawPath.length === 0 ? rawPath : `/${rawPath}`;
  const authPrefix = hasCredentials ? `${REDACTED_VALUE}:${REDACTED_VALUE}@` : '';
  const querySuffix = queryParts.length > 0 ? `?${queryParts.join('&')}` : '';
  const hashSuffix = cloned.hash.length > 0 ? scrubString(cloned.hash, opts.maxStringLength) : '';
  return truncateString(
    `${cloned.protocol}//${authPrefix}${cloned.host}${safePath}${querySuffix}${hashSuffix}`,
    opts.maxStringLength,
  );
}

function safeMapKeyToString(key: unknown): string {
  if (typeof key === 'string') return key;
  if (key === null) return 'null';
  if (key === undefined) return 'undefined';
  if (
    typeof key === 'number' ||
    typeof key === 'boolean' ||
    typeof key === 'bigint' ||
    typeof key === 'symbol'
  ) {
    return String(key);
  }
  try {
    return String(key);
  } catch {
    return '[UnprintableKey]';
  }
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
  if (Array.isArray(errRecord.errors)) {
    assignRedactedProperty(out, 'errors', errRecord.errors, depth + 1, seen, opts);
  }
  for (const [key, val] of Object.entries(errRecord)) {
    if (
      key === 'name' ||
      key === 'message' ||
      key === 'stack' ||
      key === 'code' ||
      key === 'cause' ||
      key === 'errors'
    ) {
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
    return scrubUrlObject(value, opts);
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
        assignRedactedProperty(out, safeMapKeyToString(k), v, depth + 1, seen, opts);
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
