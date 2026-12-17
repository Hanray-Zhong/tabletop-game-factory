import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const LEVEL_RANK = { debug: 0, info: 1, warn: 2, error: 3 };
const LOG_FILE_RE = /^(server|client)-(\d{4})-(\d{2})-(\d{2})(?:\.(\d+))?\.jsonl$/;
const DURATION_RE = /^(\d+(?:\.\d+)?)(ms|s|m|h|d)$/i;
const UNIT_MS = { ms: 1, s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 };
const SECRET_EXACT = new Set(['password', 'passwordhash', 'passwd', 'passphrase', 'salt', 'cookie', 'cookies', 'setcookie', 'authorization', 'proxyauthorization', 'token', 'tgfsession', 'tgpsession', 'secret', 'secrets', 'apikey', 'privatekey', 'credential', 'credentials']);
const SECRET_SEGS = new Set(['password', 'passwd', 'passphrase', 'salt', 'cookie', 'cookies', 'authorization', 'secret', 'secrets', 'credential', 'credentials']);
const TOKEN_QUALIFIERS = new Set(['hash', 'secret', 'value', 'key', 'raw', 'digest', 'cookie', 'auth', 'bearer']);
const PAIR_SECRETS = new Set(['apikey', 'privatekey', 'tgfsession', 'tgpsession']);
const HIDDEN_KEYS = new Set(['hand', 'hands', 'deck', 'decks', 'hiddencards', 'opponenthand', 'opponenthands', 'playerhand', 'playerhands', 'viewerhand', 'viewerhands', 'hiddendeck', 'hiddenhand']);
const HIDDEN_TERMINAL = new Set(['hand', 'hands', 'deck', 'decks']);
const INLINE_KEYS = 'passwordHash|password_hash|password|passwd|passphrase|salt|set-cookie|setCookie|cookies|cookie|proxy-authorization|authorization|tgp_session|tgpSession|tgf_session|tgfSession|sessionToken|session_token|seatToken|seat_token|accessToken|access_token|refreshToken|refresh_token|authToken|auth_token|csrfToken|csrf_token|idToken|id_token|tokenHash|token_hash|tokenValue|token_value|tokenSecret|token_secret|x-auth-token|x-api-key|apiKey|api_key|privateKey|private_key|clientSecret|client_secret|secrets|secret|credentials|credential|token';
const DATA_URI_RE = /\b(?:data:(?:image|application)\/[a-z0-9.+_-]+(?:;[a-z0-9=.+_-]+)*,[^\s"'`)]*|data:[a-z0-9.+_-]+\/[a-z0-9.+_-]+;base64,[^\s"'`)]*|blob:https?:[^\s"'`<>)]+|blob:null\/[^\s"'`<>)]+)/gi;
const URL_CRED_RE = /\b([a-z][a-z0-9+.-]*:\/\/)([^:\s/@"'`<>]*):([^@\s/@"'`<>]+)@/gi;
const BEARER_RE = /\bBearer\s+[^\s"',;]+/gi;
const KV_SECRET_RE = new RegExp(`\\b(${INLINE_KEYS})\\s*=\\s*(?!Bearer\\s+\\[REDACTED\\])("(?:\\\\.|[^"\\\\])*"|'(?:\\\\.|[^'\\\\])*'|[^\\s;,&"']+)`, 'gi');
const JSON_SECRET_RE = new RegExp(`("(?:${INLINE_KEYS})"\\s*:\\s*)"(?:\\\\.|[^"\\\\])*"`, 'gi');
const ESC_JSON_SECRET_RE = new RegExp(`(\\\\"(?:${INLINE_KEYS})\\\\"\\s*:\\s*)\\\\"(?:\\\\\\\\(?:\\\\"|\\\\\\\\|[^"\\\\])|\\\\[^"\\\\]|[^"\\\\])*\\\\"`, 'gi');

function scrubStr(raw, maxLen) {
  const cleaned = raw
    .replace(DATA_URI_RE, '[REDACTED_DATA_URI]')
    .replace(URL_CRED_RE, '$1[REDACTED]:[REDACTED]@')
    .replace(BEARER_RE, 'Bearer [REDACTED]')
    .replace(KV_SECRET_RE, '$1=[REDACTED]')
    .replace(JSON_SECRET_RE, '$1"[REDACTED]"')
    .replace(ESC_JSON_SECRET_RE, '$1\\"[REDACTED]\\"')
    .replace(/[A-Za-z]:\\{1,2}Users\\{1,2}[^\\\s"'`<>:)]+\\{1,2}/g, '<HOME>/')
    .replace(/[A-Za-z]:\\{1,2}Users\\{1,2}[^\\\s"'`<>:)]+/g, '<HOME>')
    .replace(/[A-Za-z]:\/Users\/[^/\s"'`<>:)]+\//g, '<HOME>/')
    .replace(/[A-Za-z]:\/Users\/[^/\s"'`<>:)]+/g, '<HOME>')
    .replace(/(?:\/(?:Users|home))\/[^/\s"'`<>:)]+\//g, '<HOME>/')
    .replace(/(?:\/(?:Users|home))\/[^/\s"'`<>:)]+/g, '<HOME>');
  if (cleaned.length <= maxLen) return cleaned;
  return maxLen <= 15 ? cleaned.slice(0, maxLen) : `${cleaned.slice(0, maxLen - 15)}...[TRUNCATED]`;
}

function classifyKey(key) {
  const segs = key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').split(/[^a-zA-Z0-9]+/).filter(Boolean).map((s) => s.toLowerCase());
  if (segs.length === 0) return 'safe';
  const compact = segs.join('');
  if (SECRET_EXACT.has(compact) || segs.some((s) => SECRET_SEGS.has(s))) return 'secret';
  const last = segs.at(-1) ?? '';
  if (last === 'token' || (segs.includes('token') && segs.some((s) => TOKEN_QUALIFIERS.has(s)))) return 'secret';
  for (let i = 0; i < segs.length - 1; i += 1) {
    if (PAIR_SECRETS.has(`${segs[i]}${segs[i + 1]}`)) return 'secret';
  }
  if (HIDDEN_KEYS.has(compact) || HIDDEN_TERMINAL.has(last) || (segs.includes('hidden') && (segs.includes('cards') || segs.includes('card')))) return 'hidden';
  return 'safe';
}

function fallbackRedactSensitive(value, options = {}) {
  const maxDepth = options.maxDepth ?? 6;
  const maxArr = options.maxArrayLength ?? 32;
  const maxStr = options.maxStringLength ?? 2048;
  const walk = (node, depth, seen) => {
    if (node === null || typeof node === 'boolean') return node;
    if (typeof node === 'number') return Number.isFinite(node) ? node : null;
    if (typeof node === 'bigint') return String(node);
    if (node === undefined || typeof node === 'function' || typeof node === 'symbol') return undefined;
    if (depth > maxDepth) return '[MAX_DEPTH]';
    if (typeof node === 'string') return scrubStr(node, maxStr);
    if (typeof node !== 'object') return undefined;
    if (node instanceof Date) return Number.isNaN(node.getTime()) ? 'Invalid Date' : node.toISOString();
    if (node instanceof ArrayBuffer || ArrayBuffer.isView(node)) return '[REDACTED_BINARY]';
    if (seen.has(node)) return '[CIRCULAR]';
    seen.add(node);
    try {
      if (Array.isArray(node)) {
        return node.slice(0, maxArr).map((item) => walk(item, depth + 1, seen) ?? null);
      }
      const out = {};
      for (const [k, v] of Object.entries(node)) {
        if (k === '__proto__' || v === undefined || typeof v === 'function' || typeof v === 'symbol') continue;
        const kind = classifyKey(k);
        if (kind === 'secret') out[k] = '[REDACTED]';
        else if (kind === 'hidden') out[k] = '[REDACTED_HIDDEN_INFO]';
        else {
          const r = walk(v, depth + 1, seen);
          if (r !== undefined) out[k] = r;
        }
      }
      return out;
    } finally {
      seen.delete(node);
    }
  };
  return walk(value, 0, new WeakSet());
}

async function loadRedactFn() {
  try {
    const coreUrl = new URL('../packages/core/dist/index.js', import.meta.url).href;
    const mod = await import(coreUrl);
    if (typeof mod?.redactSensitive === 'function') return mod.redactSensitive;
  } catch {
    // Core package not built yet; use built-in fallback sanitizer.
  }
  return fallbackRedactSensitive;
}

function parseCliArgs(argv) {
  const opts = { logsDir: 'data/logs', level: 'info', format: 'md', limit: 200, help: false };
  const flagMap = { '--logs-dir': 'logsDir', '--since': 'since', '--room': 'room', '--session': 'session', '--request': 'request', '--game': 'game', '--level': 'level', '--bundle': 'bundle', '--format': 'format' };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--help' || token === '-h') { opts.help = true; continue; }
    const eqIdx = token.indexOf('=');
    const flag = eqIdx >= 0 ? token.slice(0, eqIdx) : token;
    let val = eqIdx >= 0 ? token.slice(eqIdx + 1) : undefined;
    const takeVal = () => {
      if (val !== undefined) return val;
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${flag}`);
      i += 1;
      return argv[i];
    };
    if (Object.hasOwn(flagMap, flag)) opts[flagMap[flag]] = takeVal();
    else if (flag === '--limit') {
      val = takeVal();
      const parsed = Number(val);
      if (!Number.isInteger(parsed) || parsed < 1) throw new Error(`Invalid --limit "${val}"`);
      opts.limit = parsed;
    } else throw new Error(`Unknown option "${token}"`);
  }
  if (!Object.hasOwn(LEVEL_RANK, opts.level)) throw new Error(`Invalid --level "${opts.level}"`);
  if (opts.format !== 'md' && opts.format !== 'json') throw new Error(`Invalid --format "${opts.format}"`);
  return opts;
}

function resolveSinceMs(rawSince, hasBundle, nowMs) {
  const effective = rawSince ?? (hasBundle ? 'all' : '60m');
  if (effective.toLowerCase() === 'all') return { label: 'all', sinceMs: null };
  const match = DURATION_RE.exec(effective.trim());
  if (match) {
    const amount = Number(match[1]);
    const mult = UNIT_MS[match[2].toLowerCase()];
    return { label: effective, sinceMs: nowMs - amount * mult };
  }
  const parsed = Date.parse(effective);
  if (Number.isFinite(parsed)) return { label: effective, sinceMs: parsed };
  throw new Error(`Invalid --since "${effective}" (expected duration like 30m/2h/7d, ISO date, or all)`);
}

function getClientRequestId(entry) {
  const raw = entry.meta?.clientRequestId;
  return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : null;
}

function normalizeEntry(raw, streamHint, order, redactFn) {
  const redacted = redactFn(raw);
  const ts = (typeof redacted.ts === 'string' && redacted.ts.trim()) || (typeof redacted.receivedAt === 'string' && redacted.receivedAt.trim()) || '';
  const tsMs = Date.parse(ts);
  const level = Object.hasOwn(LEVEL_RANK, redacted.level) ? redacted.level : 'info';
  const source = typeof redacted.source === 'string' && redacted.source ? redacted.source : streamHint;
  const stream = streamHint === 'server' || source === 'server' ? 'server' : 'client';
  const entry = {
    ts,
    level,
    source,
    event: typeof redacted.event === 'string' ? redacted.event : '',
    message: typeof redacted.message === 'string' ? redacted.message : '',
  };
  for (const field of ['clientSessionId', 'requestId', 'roomCode', 'gameId', 'playerId', 'errorCode', 'stack']) {
    if (typeof redacted[field] === 'string' && redacted[field].length > 0) entry[field] = redacted[field];
  }
  if (redacted.meta && typeof redacted.meta === 'object' && !Array.isArray(redacted.meta)) entry.meta = redacted.meta;
  return { entry, stream, tsMs: Number.isFinite(tsMs) ? tsMs : null, order };
}

function entrySignature(e) {
  return `${e.clientSessionId ?? ''}\u0000${e.ts}\u0000${e.level}\u0000${e.source}\u0000${e.event}\u0000${e.message}`;
}

function readDiskLogs(logsDir, redactFn) {
  const resolvedDir = path.resolve(logsDir);
  if (!fs.existsSync(resolvedDir)) return { records: [], filesScanned: 0, malformedLines: 0 };
  const files = fs.readdirSync(resolvedDir, { withFileTypes: true })
    .filter((d) => d.isFile())
    .map((d) => ({ name: d.name, match: LOG_FILE_RE.exec(d.name) }))
    .filter((x) => x.match !== null)
    .sort((a, b) => {
      const da = `${a.match[2]}-${a.match[3]}-${a.match[4]}`;
      const db = `${b.match[2]}-${b.match[3]}-${b.match[4]}`;
      if (da !== db) return da.localeCompare(db);
      const ia = a.match[5] ? Number(a.match[5]) : 0;
      const ib = b.match[5] ? Number(b.match[5]) : 0;
      return ia - ib || a.match[1].localeCompare(b.match[1]);
    });
  const records = [];
  let malformedLines = 0;
  let order = 0;
  for (const file of files) {
    const lines = fs.readFileSync(path.join(resolvedDir, file.name), 'utf8').split(/\r?\n/);
    for (const rawLine of lines) {
      const trimmed = rawLine.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) { malformedLines += 1; continue; }
        records.push(normalizeEntry(parsed, file.match[1], order++, redactFn));
      } catch {
        malformedLines += 1;
      }
    }
  }
  return { records, filesScanned: files.length, malformedLines };
}

function matchesDirectScope(entry, filters) {
  if (filters.game && entry.gameId !== filters.game) return false;
  if (filters.request && entry.requestId !== filters.request && getClientRequestId(entry) !== filters.request) return false;
  if (filters.session && filters.room) {
    if (entry.clientSessionId) return entry.clientSessionId === filters.session && (!entry.roomCode || entry.roomCode === filters.room);
    return entry.roomCode ? entry.roomCode === filters.room : false;
  }
  if (filters.session) return entry.clientSessionId === filters.session;
  if (filters.room) return entry.roomCode === filters.room;
  return true;
}

function matchesCorrelatedRequest(entry, filters, correlatedRequestIds) {
  const clientReqId = getClientRequestId(entry);
  if (!((entry.requestId && correlatedRequestIds.has(entry.requestId)) || (clientReqId && correlatedRequestIds.has(clientReqId)))) return false;
  if (filters.game && entry.gameId && entry.gameId !== filters.game) return false;
  if (filters.session && entry.clientSessionId && entry.clientSessionId !== filters.session) return false;
  if (filters.room && entry.roomCode && entry.roomCode !== filters.room) return false;
  return true;
}

function summarizeReplay(replay, redactFn) {
  if (!replay || typeof replay !== 'object') return null;
  const actions = Array.isArray(replay.actionLog) ? replay.actionLog : [];
  return redactFn({
    gameId: replay.gameId ?? null, seed: replay.seed ?? null,
    players: Array.isArray(replay.config?.playerIds) ? replay.config.playerIds : [],
    actionCount: actions.length, finalStateHash: replay.finalStateHash ?? null, activePackMeta: replay.activePackMeta ?? null,
    lastActions: actions.slice(-5).map((item, idx) => ({ step: Math.max(0, actions.length - 5) + idx + 1, actorId: item?.actorId ?? null, type: item?.action?.type ?? null })),
  });
}

function aggregateErrors(timeline) {
  const map = new Map();
  for (const item of timeline) {
    if (item.level !== 'error') continue;
    const key = `${item.source}\u0000${item.event}\u0000${item.errorCode ?? ''}\u0000${item.message}`;
    let group = map.get(key);
    if (!group) {
      group = { source: item.source, event: item.event, errorCode: item.errorCode ?? null, message: item.message, count: 0, firstTs: item.ts, lastTs: item.ts, requestIds: [] };
      map.set(key, group);
    }
    group.count += 1;
    group.lastTs = item.ts;
    if (item.requestId && group.requestIds.length < 5 && !group.requestIds.includes(item.requestId)) group.requestIds.push(item.requestId);
  }
  return Array.from(map.values());
}

function formatMarkdown(report, redactFn) {
  const lines = ['# AI 排障日志汇总报告', '', '## 概览统计',
    `- 日志总数：${report.summary.total}（匹配 ${report.summary.matchedTotal}，错误 ${report.summary.errorCount}，告警 ${report.summary.warnCount}，服务端 ${report.summary.serverCount}，客户端 ${report.summary.clientCount}）`,
    `- 扫描文件：${report.summary.filesScanned} 个，跳过残行：${report.summary.malformedLines} 行，时间窗：${report.filters.since}，最低级别：${report.filters.level}`,
    `- 关联过滤：session=${report.filters.session ?? '无'}，room=${report.filters.room ?? '无'}，request=${report.filters.request ?? '无'}，game=${report.filters.game ?? '无'}`,
    '', '## 错误聚合'];
  if (report.errors.length === 0) lines.push('- （无错误记录）');
  else for (const err of report.errors) lines.push(`- [${err.count}x] (${err.source}) ${err.event}${err.errorCode ? ` [${err.errorCode}]` : ''}: ${err.message}${err.requestIds.length > 0 ? ` (requestId: ${err.requestIds.join(', ')})` : ''}`);
  lines.push('', '## 时间线');
  if (report.timeline.length === 0) lines.push('- （无匹配日志）');
  else for (const item of report.timeline) {
    const tags = [item.requestId && `req=${item.requestId}`, item.clientSessionId && `cs=${item.clientSessionId}`, item.roomCode && `room=${item.roomCode}`, item.gameId && `game=${item.gameId}`, item.errorCode && `code=${item.errorCode}`].filter(Boolean).join(' ');
    lines.push(`- ${item.ts} [${item.level.toUpperCase()}] (${item.source}) ${item.event}: ${item.message}${tags ? ` | ${tags}` : ''}`);
  }
  lines.push('', '## 回放摘要');
  if (report.bundleSummary) lines.push(`- 诊断包：clientSessionId=${report.bundleSummary.clientSessionId}，mode=${report.bundleSummary.mode}，gameId=${report.bundleSummary.gameId}，scenarioId=${report.bundleSummary.scenarioId ?? '无'}`);
  if (report.replaySummary) lines.push(`- 回放：gameId=${report.replaySummary.gameId}，seed=${report.replaySummary.seed}，总步数=${report.replaySummary.actionCount}，finalStateHash=${report.replaySummary.finalStateHash}`);
  else lines.push('- （无 Replay 快照）');
  const rawMd = `${lines.join('\n')}\n`;
  return redactFn(rawMd, { maxStringLength: Math.max(rawMd.length + 1024, 65_536) });
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    process.stdout.write('Usage: node scripts/collect-ai-logs.mjs [--logs-dir data/logs] [--since 60m|ISO|all] [--room code] [--session id] [--request id] [--game id] [--level debug|info|warn|error] [--bundle path] [--format md|json] [--limit 200]\n');
    return;
  }
  const redactFn = await loadRedactFn();
  const rawBundle = opts.bundle ? JSON.parse(fs.readFileSync(path.resolve(opts.bundle), 'utf8')) : null;
  const { label: sinceLabel, sinceMs } = resolveSinceMs(opts.since, Boolean(rawBundle), Date.now());
  const filters = {
    since: sinceLabel,
    level: opts.level,
    session: opts.session || (typeof rawBundle?.clientSessionId === 'string' && rawBundle.clientSessionId.trim()) || null,
    room: opts.room || (typeof rawBundle?.roomCode === 'string' && rawBundle.roomCode.trim()) || null,
    request: opts.request || null,
    game: opts.game || null,
  };
  const disk = readDiskLogs(opts.logsDir, redactFn);
  const diskSigs = new Map();
  for (const rec of disk.records) {
    if (rec.stream === 'client') diskSigs.set(entrySignature(rec.entry), (diskSigs.get(entrySignature(rec.entry)) ?? 0) + 1);
  }
  const allRecords = [...disk.records];
  let nextOrder = disk.records.length;
  const bundleSessionId = typeof rawBundle?.clientSessionId === 'string' ? rawBundle.clientSessionId.trim() : '';
  for (const item of Array.isArray(rawBundle?.clientLogs) ? rawBundle.clientLogs : []) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const normalized = normalizeEntry(item, 'client', nextOrder++, redactFn);
    if (!normalized.entry.clientSessionId && bundleSessionId) normalized.entry.clientSessionId = redactFn(bundleSessionId);
    const sig = entrySignature(normalized.entry);
    const count = diskSigs.get(sig) ?? 0;
    if (count > 0) { diskSigs.set(sig, count - 1); continue; }
    allRecords.push(normalized);
  }
  const inTime = allRecords.filter((rec) => sinceMs === null || (rec.tsMs !== null && rec.tsMs >= sinceMs));
  const correlatedReqs = new Set();
  for (const r of inTime) {
    if (!matchesDirectScope(r.entry, filters)) continue;
    if (r.entry.requestId) correlatedReqs.add(r.entry.requestId);
    const cr = getClientRequestId(r.entry);
    if (cr) correlatedReqs.add(cr);
  }
  const minRank = LEVEL_RANK[opts.level];
  const matched = inTime
    .filter((rec) => (matchesDirectScope(rec.entry, filters) || matchesCorrelatedRequest(rec.entry, filters, correlatedReqs)) && LEVEL_RANK[rec.entry.level] >= minRank)
    .sort((a, b) => (a.tsMs ?? 0) - (b.tsMs ?? 0) || a.order - b.order);
  const sliced = matched.length > opts.limit ? matched.slice(-opts.limit) : matched;
  const timeline = sliced.map((rec) => rec.entry);
  const errorCount = timeline.filter((e) => e.level === 'error').length;
  const warnCount = timeline.filter((e) => e.level === 'warn').length;
  const serverCount = sliced.filter((r) => r.stream === 'server').length;
  const report = {
    filters: redactFn(filters),
    summary: { total: timeline.length, matchedTotal: matched.length, truncated: matched.length > timeline.length, errorCount, warnCount, serverCount, clientCount: sliced.length - serverCount, filesScanned: disk.filesScanned, malformedLines: disk.malformedLines },
    bundleSummary: rawBundle ? redactFn({ schemaVersion: rawBundle.schemaVersion ?? 1, exportedAt: rawBundle.exportedAt ?? null, clientSessionId: rawBundle.clientSessionId ?? null, gameId: rawBundle.gameId ?? null, mode: rawBundle.mode ?? null, roomCode: rawBundle.roomCode ?? null, scenarioId: rawBundle.scenarioId ?? null, viewport: rawBundle.viewport ?? null, activePackMeta: rawBundle.activePackMeta ?? null, summary: rawBundle.summary ?? null }) : null,
    replaySummary: summarizeReplay(rawBundle?.replay, redactFn),
    errors: aggregateErrors(timeline),
    timeline,
  };
  process.stdout.write(opts.format === 'json' ? `${JSON.stringify(report, null, 2)}\n` : formatMarkdown(report, redactFn));
}

main().catch((err) => {
  process.stderr.write(`[collect-ai-logs] ${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
});
