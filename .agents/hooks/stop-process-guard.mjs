import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ACTIVE_GATE_RUNNER_RE = /\b(?:tgf-pipeline|tgf_pipeline|playwright)\b/i;

function respond(payload) {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

function readStdinPayload() {
  try {
    const raw = fs.readFileSync(0, 'utf8').trim();
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function defaultResolvePidCwd(pid) {
  try {
    const out = execFileSync('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'], {
      encoding: 'utf8',
      timeout: 2000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    for (const line of out.split(/\r?\n/)) {
      if (line.startsWith('n') && line.length > 1) {
        return line.slice(1);
      }
    }
    return null;
  } catch {
    return null;
  }
}

function hasRelativeServerOrViteTarget(command) {
  for (const rawToken of command.split(/\s+/)) {
    const token = rawToken.replace(/^['"]|['"]$/g, '');
    if (!token || token.startsWith('/')) continue;
    if (token.includes('packages/server') || /\bvite\b/.test(token)) {
      return true;
    }
  }
  return false;
}

function isPathInside(candidatePath, baseDir) {
  if (!candidatePath || !baseDir) return false;
  const resolvedCandidate = path.resolve(candidatePath);
  const resolvedBase = path.resolve(baseDir);
  const rel = path.relative(resolvedBase, resolvedCandidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function parseProcessTable(psOutput) {
  const rows = [];
  const byPid = new Map();
  for (const rawLine of psOutput.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    // Support both 3-column `pid ppid command` (live ps) and legacy 2-column `pid command` (unit fixtures).
    const threeCol = line.match(/^(\d+)\s+(\d+)\s+([\s\S]+)$/);
    if (threeCol) {
      const entry = {
        pid: Number(threeCol[1]),
        ppid: Number(threeCol[2]),
        command: threeCol[3],
      };
      rows.push(entry);
      byPid.set(entry.pid, entry);
      continue;
    }
    const twoCol = line.match(/^(\d+)\s+([\s\S]+)$/);
    if (twoCol) {
      const entry = {
        pid: Number(twoCol[1]),
        ppid: null,
        command: twoCol[2],
      };
      rows.push(entry);
      byPid.set(entry.pid, entry);
    }
  }
  return { rows, byPid };
}

function isOwnedByActiveGateRunner(entry, byPid) {
  if (entry.ppid === null || entry.ppid <= 1) return false;
  const visited = new Set([entry.pid]);
  let cursor = entry.ppid;
  for (let depth = 0; depth < 16 && cursor > 1; depth += 1) {
    if (visited.has(cursor)) break;
    visited.add(cursor);
    const parent = byPid.get(cursor);
    if (!parent) break;
    if (ACTIVE_GATE_RUNNER_RE.test(parent.command)) {
      return true;
    }
    if (parent.ppid === null) break;
    cursor = parent.ppid;
  }
  return false;
}

export function parseLingeringProcesses(
  psOutput,
  cwd,
  currentPid = process.pid,
  resolvePidCwd = defaultResolvePidCwd,
) {
  if (!cwd || !psOutput) return [];
  const { rows, byPid } = parseProcessTable(psOutput);
  const results = [];
  for (const entry of rows) {
    const { pid, command } = entry;
    if (pid === currentPid) continue;

    const matchesTarget = command.includes('packages/server') || /\bvite\b/.test(command);
    if (!matchesTarget) continue;

    // Exclude child webServers currently owned by an active `tgf-pipeline` or `playwright` run.
    if (isOwnedByActiveGateRunner(entry, byPid)) continue;

    if (command.includes(cwd)) {
      results.push({ pid, command });
      continue;
    }

    if (hasRelativeServerOrViteTarget(command)) {
      const procCwd = resolvePidCwd(pid);
      if (procCwd && isPathInside(procCwd, cwd)) {
        results.push({ pid, command });
      }
    }
  }
  return results;
}

function readPsOutput() {
  try {
    return execFileSync('ps', ['-ax', '-o', 'pid=,ppid=,command='], {
      encoding: 'utf8',
      timeout: 7000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return '';
  }
}

export function evaluateStopPayload(
  payload,
  psOutputOverride,
  resolvePidCwd = defaultResolvePidCwd,
) {
  if (payload?.continuationActive === true) {
    return { decision: 'allow' };
  }

  const cwd = String(payload?.cwd ?? '').trim();
  if (!cwd) {
    return { decision: 'allow' };
  }

  const psOutput = psOutputOverride === undefined ? readPsOutput() : psOutputOverride;
  const lingering = parseLingeringProcesses(psOutput, cwd, process.pid, resolvePidCwd);
  if (lingering.length > 0) {
    const summary = lingering.map((item) => `PID ${item.pid}`).join(', ');
    return {
      decision: 'continue',
      reason: `Detected lingering workspace processes (${summary}) matching packages/server or vite. Terminate them before stopping.`,
    };
  }

  return { decision: 'allow' };
}

function main() {
  const payload = readStdinPayload();
  respond(evaluateStopPayload(payload));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
