import { spawn } from 'node:child_process';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GRACEFUL_CLEANUP_TIMEOUT_MS = 4_000;

const STAGES = [
  {
    name: 'build',
    command: 'pnpm',
    args: ['--config.verify-deps-before-run=false', 'build'],
  },
  {
    name: 'typecheck',
    command: 'pnpm',
    args: ['--config.verify-deps-before-run=false', 'typecheck'],
  },
  {
    name: 'lint',
    command: path.join(REPO_ROOT, 'node_modules/.bin/eslint'),
    args: ['--max-warnings', '0', '.'],
  },
  {
    name: 'clause-coverage',
    command: 'node',
    args: [path.join(REPO_ROOT, 'scripts/check-clause-coverage.mjs'), 'reference-duel'],
  },
  {
    name: 'vitest',
    command: path.join(REPO_ROOT, 'node_modules/.bin/vitest'),
    args: ['run', '--maxWorkers=1'],
    env: { TMPDIR: '/tmp' },
  },
  {
    name: 'playwright',
    command: path.join(REPO_ROOT, 'node_modules/.bin/playwright'),
    args: ['test'],
  },
];

let activeChild = null;
let abortSignal = null;

function terminateProcessGroup(child, signal) {
  if (!child || child.pid === undefined || child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  try {
    process.kill(-child.pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      // Process already exited.
    }
  }
}

async function cleanupActiveChild(signal = 'SIGTERM') {
  const child = activeChild;
  if (!child) return;
  terminateProcessGroup(child, signal);
  await new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      terminateProcessGroup(child, 'SIGKILL');
      resolve();
    }, GRACEFUL_CLEANUP_TIMEOUT_MS);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

function runStage(stage) {
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    console.log(`\n[verify:m1] >>> Running stage "${stage.name}": ${stage.command} ${stage.args.join(' ')}`);

    const child = spawn(stage.command, stage.args, {
      cwd: REPO_ROOT,
      stdio: ['ignore', 'inherit', 'inherit'],
      detached: true,
      env: {
        ...process.env,
        ...(stage.env ?? {}),
      },
    });
    activeChild = child;

    child.once('error', (err) => {
      if (activeChild === child) activeChild = null;
      reject(err);
    });

    child.once('exit', (code, signal) => {
      if (activeChild === child) activeChild = null;
      const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(2);
      if (code === 0) {
        console.log(`[verify:m1] <<< Stage "${stage.name}" passed (${elapsedSec}s)`);
        resolve();
        return;
      }
      const detail = signal ? `signal ${signal}` : `exit code ${String(code)}`;
      reject(new Error(`Stage "${stage.name}" failed (${detail}) after ${elapsedSec}s`));
    });
  });
}

function installSignalForwarding() {
  const handleSignal = (signal) => {
    if (abortSignal) return;
    abortSignal = signal;
    console.error(`\n[verify:m1] Received ${signal}, cleaning up active child processes...`);
    void cleanupActiveChild(signal).finally(() => {
      process.exit(signal === 'SIGINT' ? 130 : 143);
    });
  };

  process.on('SIGINT', handleSignal);
  process.on('SIGTERM', handleSignal);
  return () => {
    process.off('SIGINT', handleSignal);
    process.off('SIGTERM', handleSignal);
  };
}

async function main() {
  const uninstallSignals = installSignalForwarding();
  const totalStart = Date.now();

  try {
    for (const stage of STAGES) {
      if (abortSignal) break;
      await runStage(stage);
    }
    if (!abortSignal) {
      const totalSec = ((Date.now() - totalStart) / 1000).toFixed(2);
      console.log(`\n[verify:m1] ALL ${STAGES.length} STAGES PASSED (${totalSec}s)`);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`\n[verify:m1] FAILED: ${message}`);
    process.exitCode = 1;
  } finally {
    await cleanupActiveChild('SIGTERM');
    uninstallSignals();
  }
}

await main();
