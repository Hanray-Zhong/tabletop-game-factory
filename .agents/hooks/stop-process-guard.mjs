import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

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

function findLingeringProcesses(cwd) {
  if (!cwd) return [];
  let output = '';
  try {
    output = execFileSync('ps', ['-ax', '-o', 'pid=,command='], {
      encoding: 'utf8',
      timeout: 3000,
    });
  } catch {
    return [];
  }

  const results = [];
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = line.match(/^(\d+)\s+([\s\S]+)$/);
    if (!match) continue;
    const pid = Number(match[1]);
    const command = match[2];
    if (pid === process.pid) continue;
    if (!command.includes(cwd)) continue;
    if (command.includes('packages/server') || /\bvite\b/.test(command)) {
      results.push({ pid, command });
    }
  }
  return results;
}

function main() {
  const payload = readStdinPayload();
  if (payload?.continuationActive === true) {
    respond({ decision: 'allow' });
    return;
  }

  const cwd = String(payload?.cwd ?? '').trim();
  const lingering = findLingeringProcesses(cwd);
  if (lingering.length > 0) {
    const summary = lingering.map((item) => `PID ${item.pid}`).join(', ');
    respond({
      decision: 'continue',
      reason: `Detected lingering workspace processes (${summary}) matching packages/server or vite. Terminate them before stopping.`,
    });
    return;
  }

  respond({ decision: 'allow' });
}

main();
