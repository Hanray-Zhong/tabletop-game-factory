import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const SPEC_HASH_REL_PATHS = ['rules/kb/clauses.json', 'rules/kb/ambiguities.json', 'assets/slots.json'];
export const IGNORED_SOURCE_NAMES = new Set([
  'dist', 'node_modules', '.venv', '__pycache__', '.DS_Store', '.git', '.vite', '.pytest_cache',
]);

const STATE_FILE = '.pipeline-state.json';
const GAME_MARKERS = [STATE_FILE, 'rules', 'assets', 'prototype', 'app', 'approval'];
const GUARDED_PREFIXES = [STATE_FILE, 'rules/', 'app/', 'prototype/', 'assets/', 'approval/'];
const compareCodePoint = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

export function normalizeLf(buf) {
  const input = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  const len = input.length;
  let crlfCount = 0;
  for (let i = 0; i < len - 1; i += 1) {
    if (input[i] === 0x0d && input[i + 1] === 0x0a) crlfCount += 1;
  }
  if (crlfCount === 0) return input;
  const out = Buffer.allocUnsafe(len - crlfCount);
  for (let i = 0, j = 0; i < len; i += 1) {
    if (i < len - 1 && input[i] === 0x0d && input[i + 1] === 0x0a) continue;
    out[j] = input[i];
    j += 1;
  }
  return out;
}

function sanitizeRelPath(relPath) {
  if (!relPath || ['\0', '\n', '\r', ':'].some((ch) => relPath.includes(ch))) {
    throw new Error(`Unsafe relative manifest path: ${JSON.stringify(relPath)}`);
  }
  const posix = relPath.replace(/\\/g, '/');
  if (posix.startsWith('/')) {
    throw new Error(`Absolute path not allowed in manifest: ${JSON.stringify(relPath)}`);
  }
  const parts = posix.split('/');
  if (parts.some((part) => part === '' || part === '.' || part === '..')) {
    throw new Error(`Invalid path segment in manifest path: ${JSON.stringify(relPath)}`);
  }
  return parts.join('/');
}

function isPathInside(candidatePath, baseDir) {
  const rel = path.relative(baseDir, candidatePath);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function hashFileManifest(baseDir, relPaths) {
  const uniqueSorted = [...new Set(relPaths.map(sanitizeRelPath))].sort(compareCodePoint);
  if (uniqueSorted.length === 0) {
    throw new Error('Cannot compute file manifest hash for an empty file list');
  }
  const resolvedBase = fs.realpathSync(baseDir);
  const hash = crypto.createHash('sha256');
  for (const rel of uniqueSorted) {
    const target = fs.realpathSync(path.join(resolvedBase, ...rel.split('/')));
    if (!isPathInside(target, resolvedBase)) {
      throw new Error(`Manifest path escapes base directory: ${JSON.stringify(rel)}`);
    }
    if (!fs.statSync(target).isFile()) {
      throw new Error(`Manifest file not found: ${target}`);
    }
    hash.update(Buffer.from(`FILE:${rel}\n`, 'utf8'));
    hash.update(normalizeLf(fs.readFileSync(target)));
    hash.update(Buffer.from('\n', 'utf8'));
  }
  return `sha256:${hash.digest('hex')}`;
}

export function collectSourceRelPaths(gameDir, subdir) {
  const cleanSubdir = sanitizeRelPath(subdir);
  if (!fs.existsSync(gameDir)) return [];
  const resolvedGame = fs.realpathSync(gameDir);
  const candidateDir = path.join(resolvedGame, ...cleanSubdir.split('/'));
  if (!fs.existsSync(candidateDir)) return [];
  const targetDir = fs.realpathSync(candidateDir);
  if (!isPathInside(targetDir, resolvedGame) || !fs.statSync(targetDir).isDirectory()) return [];

  const collected = [];
  const walk = (dirPath) => {
    const subdirs = [];
    const files = [];
    for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
      const { name } = entry;
      if (IGNORED_SOURCE_NAMES.has(name) || name.startsWith('._') || entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) subdirs.push(name);
      else if (entry.isFile()) files.push(name);
    }
    subdirs.sort(compareCodePoint);
    files.sort(compareCodePoint);
    for (const fname of files) {
      collected.push(path.relative(resolvedGame, path.join(dirPath, fname)).split(path.sep).join('/'));
    }
    for (const dname of subdirs) walk(path.join(dirPath, dname));
  };
  walk(targetDir);
  collected.sort(compareCodePoint);
  return collected;
}

export const computeSpecHash = (gameDir) => hashFileManifest(gameDir, SPEC_HASH_REL_PATHS);
export const computePrototypeHash = (gameDir) =>
  hashFileManifest(gameDir, collectSourceRelPaths(gameDir, 'prototype/src'));
export const computeAppHash = (gameDir) =>
  hashFileManifest(gameDir, collectSourceRelPaths(gameDir, 'app/src'));

function resolveThroughSymlinks(targetPath) {
  const abs = path.resolve(targetPath);
  const trailing = [];
  let cursor = abs;
  while (!fs.existsSync(cursor)) {
    const parent = path.dirname(cursor);
    if (parent === cursor) return abs;
    trailing.unshift(path.basename(cursor));
    cursor = parent;
  }
  let realBase = cursor;
  try {
    realBase = fs.realpathSync(cursor);
  } catch {
    realBase = cursor;
  }
  return trailing.length > 0 ? path.join(realBase, ...trailing) : realBase;
}

function extractGameTarget(rawPath, cwd) {
  const rawCwd = path.resolve(cwd || process.cwd());
  const resolvedCwd = resolveThroughSymlinks(rawCwd);
  const resolvedTarget = resolveThroughSymlinks(path.resolve(rawCwd, rawPath.replace(/\\/g, '/')));

  if (isPathInside(resolvedTarget, resolvedCwd)) {
    const relParts = path.relative(resolvedCwd, resolvedTarget).split(path.sep).filter(Boolean);
    const lowerParts = relParts.map((part) => part.toLowerCase());
    if (lowerParts[0] === 'games' && relParts.length >= 3) {
      return {
        gameId: relParts[1],
        gameRoot: path.join(resolvedCwd, relParts[0], relParts[1]),
        subpath: relParts.slice(2).join('/'),
      };
    }
    if (lowerParts[0] === '.worktrees' && lowerParts[2] === 'games' && relParts.length >= 5) {
      return {
        gameId: relParts[3],
        gameRoot: path.join(resolvedCwd, relParts[0], relParts[1], relParts[2], relParts[3]),
        subpath: relParts.slice(4).join('/'),
      };
    }
  }

  const normalized = resolvedTarget.split(path.sep).join('/');
  const lowerNormalized = normalized.toLowerCase();
  const candidates = [];
  for (let pos = 0; pos < lowerNormalized.length; ) {
    const idx = lowerNormalized.indexOf('/games/', pos);
    if (idx === -1) break;
    const parts = normalized.slice(idx + '/games/'.length).split('/').filter(Boolean);
    if (parts.length >= 2) {
      candidates.push({
        gameId: parts[0],
        gameRoot: path.resolve(`${normalized.slice(0, idx)}${normalized.slice(idx, idx + '/games/'.length)}${parts[0]}`),
        subpath: parts.slice(1).join('/'),
      });
    }
    pos = idx + '/games/'.length;
  }
  if (candidates.length <= 1) return candidates[0] ?? null;
  const byMarker = candidates.filter((c) => GAME_MARKERS.some((m) => fs.existsSync(path.join(c.gameRoot, m))));
  if (byMarker.length > 0) return byMarker.at(-1) ?? null;
  const byPrefix = candidates.filter((c) => {
    const lowerSub = c.subpath.toLowerCase();
    return GUARDED_PREFIXES.some((p) => lowerSub === p || lowerSub.startsWith(p));
  });
  return (byPrefix.length > 0 ? byPrefix : candidates).at(-1) ?? null;
}

function readStateFile(gameRoot) {
  const statePath = path.join(gameRoot, STATE_FILE);
  if (!fs.existsSync(statePath)) return { exists: false, state: null, error: null };
  try {
    const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { exists: true, state: null, error: `${statePath} must contain a JSON object` };
    }
    return { exists: true, state: parsed, error: null };
  } catch (err) {
    return { exists: true, state: null, error: `Failed to parse ${statePath}: ${err instanceof Error ? err.message : String(err)}` };
  }
}

function verifyHashLock({ label, gameId, gameRoot, lock, hashField, hashFn, approveCmd }) {
  if (lock?.approved !== true || typeof lock[hashField] !== 'string' || !lock[hashField]) {
    return `${label} is not approved for game "${gameId}". Run \`${approveCmd}\` after human sign-off.`;
  }
  let liveDigest;
  try {
    liveDigest = hashFn(gameRoot);
  } catch (err) {
    return `Cannot verify ${label} ${hashField} for game "${gameId}": ${err instanceof Error ? err.message : String(err)}.`;
  }
  if (liveDigest !== lock[hashField]) {
    return `${label} ${hashField} drift detected for game "${gameId}" (locked ${lock[hashField]}, live ${liveDigest}). Re-approve via \`${approveCmd}\`.`;
  }
  return null;
}

function checkGate1(gameId, gameRoot, stateInfo) {
  const approveCmd = `uv run --project pipeline/cli tgf-pipeline approve-gate1 --game ${gameId} --framework <stack>`;
  if (!stateInfo.exists) {
    return `Missing ${STATE_FILE} for game "${gameId}". Initialize and run \`${approveCmd}\` before editing rules/src/** or app/**.`;
  }
  if (stateInfo.error || !stateInfo.state) {
    return `Invalid ${STATE_FILE} for game "${gameId}": ${stateInfo.error ?? 'corrupt state'}.`;
  }
  const { state } = stateInfo;
  if (typeof state.gameId !== 'string' || state.gameId !== gameId) {
    return `${STATE_FILE} gameId "${String(state.gameId ?? '')}" does not match target game "${gameId}".`;
  }
  return verifyHashLock({
    label: 'Gate #1',
    gameId,
    gameRoot,
    lock: state.gate1,
    hashField: 'specHash',
    hashFn: computeSpecHash,
    approveCmd,
  });
}

function checkGate2(gameId, gameRoot, stateInfo) {
  return (
    checkGate1(gameId, gameRoot, stateInfo) ??
    verifyHashLock({
      label: 'Gate #2',
      gameId,
      gameRoot,
      lock: stateInfo.state.gate2,
      hashField: 'prototypeHash',
      hashFn: computePrototypeHash,
      approveCmd: `uv run --project pipeline/cli tgf-pipeline approve-gate2 --game ${gameId}`,
    })
  );
}

export function evaluatePipelineGatePayload(payload) {
  const toolName = payload?.toolCall?.name;
  if (toolName !== 'write_file' && toolName !== 'edit_file') return { decision: 'allow' };
  const args = payload?.toolCall?.args ?? {};
  const rawPath = String(args.Path ?? args.path ?? '').trim();
  if (!rawPath) return { decision: 'allow' };

  const target = extractGameTarget(rawPath, String(payload?.cwd ?? '').trim() || process.cwd());
  if (!target) return { decision: 'allow' };

  const { gameId, gameRoot, subpath } = target;
  const lowerSubpath = subpath.toLowerCase();
  if (lowerSubpath === STATE_FILE) {
    return {
      decision: 'deny',
      reason: `Direct write/edit to games/${gameId}/${STATE_FILE} is forbidden. Mutate pipeline state exclusively via \`uv run --project pipeline/cli tgf-pipeline\`.`,
    };
  }

  const stateInfo = readStateFile(gameRoot);
  if (stateInfo.exists && stateInfo.state?.fixLoop?.halted === true) {
    const detail = stateInfo.state.fixLoop.haltedReason ? ` (${stateInfo.state.fixLoop.haltedReason})` : '';
    return {
      decision: 'deny',
      reason: `Pipeline fix loop is halted for game "${gameId}"${detail}. Inspect data/pipeline/${gameId}/circuit-breaker-report.md and run \`uv run --project pipeline/cli tgf-pipeline reset-fix-loop --game ${gameId} --reason "<reason>"\` before editing games/${gameId}/**.`,
    };
  }

  if (lowerSubpath === 'rules/src' || lowerSubpath.startsWith('rules/src/')) {
    const reason = checkGate1(gameId, gameRoot, stateInfo);
    return reason ? { decision: 'deny', reason } : { decision: 'allow' };
  }
  if (lowerSubpath === 'app' || lowerSubpath.startsWith('app/')) {
    const reason = checkGate2(gameId, gameRoot, stateInfo);
    return reason ? { decision: 'deny', reason } : { decision: 'allow' };
  }
  if (stateInfo.exists && stateInfo.error) {
    return {
      decision: 'deny',
      reason: `Corrupt ${STATE_FILE} for game "${gameId}": ${stateInfo.error}. Repair via \`tgf-pipeline\` before editing games/${gameId}/**.`,
    };
  }
  return { decision: 'allow' };
}

function main() {
  let payload = null;
  try {
    const raw = fs.readFileSync(0, 'utf8').trim();
    payload = raw ? JSON.parse(raw) : null;
  } catch {
    payload = null;
  }
  process.stdout.write(`${JSON.stringify(evaluatePipelineGatePayload(payload))}\n`);
}

function isDirectExecution() {
  if (!process.argv[1]) return false;
  if (import.meta.url === pathToFileURL(process.argv[1]).href) return true;
  try {
    return import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
}

if (isDirectExecution()) main();
