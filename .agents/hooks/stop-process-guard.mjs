import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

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

export function parseLingeringProcesses(psOutput, cwd, currentPid = process.pid) {
  if (!cwd || !psOutput) return [];
  const results = [];
  for (const rawLine of psOutput.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = line.match(/^(\d+)\s+([\s\S]+)$/);
    if (!match) continue;
    const pid = Number(match[1]);
    const command = match[2];
    if (pid === currentPid) continue;
    if (!command.includes(cwd)) continue;
    if (command.includes('packages/server') || /\bvite\b/.test(command)) {
      results.push({ pid, command });
    }
  }
  return results;
}

function readPsOutput() {
  try {
    return execFileSync('ps', ['-ax', '-o', 'pid=,command='], {
      encoding: 'utf8',
      timeout: 3000,
    });
  } catch {
    return '';
  }
}

export function evaluateStopPayload(payload, psOutputOverride) {
  if (payload?.continuationActive === true) {
    return { decision: 'allow' };
  }

  const cwd = String(payload?.cwd ?? '').trim();
  if (!cwd) {
    return { decision: 'allow' };
  }

  const psOutput = psOutputOverride === undefined ? readPsOutput() : psOutputOverride;
  const lingering = parseLingeringProcesses(psOutput, cwd);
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
