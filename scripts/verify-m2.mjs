import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PIPELINE_CLI_DIR = path.join(REPO_ROOT, 'pipeline', 'cli');
const GRACEFUL_CLEANUP_TIMEOUT_MS = 4_000;

function resolveUvBinary() {
  const pathDirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  const candidates = [...pathDirs.map((dir) => path.join(dir, 'uv')), '/opt/homebrew/bin/uv'];
  for (const candidate of candidates) {
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // Skip unreadable or non-executable candidate.
    }
  }
  return 'uv';
}

const UV_BIN = resolveUvBinary();

function verifyReferenceDuelCliStatusAndCopyright() {
  const startedAt = Date.now();
  console.log('\n[verify:m2] >>> Running stage "reference-duel-cli-gate"');

  const runCliJson = (subArgs) => {
    const args = [
      'run',
      '--offline',
      '--project',
      PIPELINE_CLI_DIR,
      'tgf-pipeline',
      '--repo-root',
      REPO_ROOT,
      ...subArgs,
      '--json',
    ];
    const res = spawnSync(UV_BIN, args, {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    if (res.status !== 0) {
      throw new Error(
        `tgf-pipeline ${subArgs.join(' ')} failed (exit ${String(res.status)}): ${res.stderr || res.stdout}`,
      );
    }
    return JSON.parse(res.stdout);
  };

  const status = runCliJson(['status', '--game', 'reference-duel']);
  const requiredTrue = [
    'stateExists',
    'gate1Approved',
    'gate2Approved',
    'gate3Approved',
    'specHashValid',
    'prototypeHashValid',
    'canEditRulesSrc',
    'canEditAppSrc',
  ];
  for (const field of requiredTrue) {
    if (status[field] !== true) {
      throw new Error(
        `reference-duel pipeline status check failed: expected ${field}=true, got ${String(status[field])}`,
      );
    }
  }
  if (status.halted !== false || status.openAmbiguitiesCount !== 0) {
    throw new Error(
      `reference-duel pipeline status unexpected: halted=${String(status.halted)}, openAmbiguities=${String(status.openAmbiguitiesCount)}`,
    );
  }

  const copyright = runCliJson(['check-copyright', '--game', 'reference-duel']);
  if (copyright.passed !== true || (copyright.findings?.length ?? 0) > 0) {
    throw new Error(
      `reference-duel copyright check failed: ${JSON.stringify(copyright.findings)}`,
    );
  }

  const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(2);
  console.log(
    `[verify:m2] <<< Stage "reference-duel-cli-gate" passed (${elapsedSec}s) [phase=${status.phase}, findings=0]`,
  );
}

const SKIP_M1 = process.argv.includes('--skip-m1');

const STAGES = [
  {
    name: 'python-lint',
    command: UV_BIN,
    args: ['run', '--offline', '--project', PIPELINE_CLI_DIR, 'ruff', 'check', PIPELINE_CLI_DIR],
  },
  {
    name: 'python-tests',
    command: UV_BIN,
    args: ['run', '--offline', '--directory', PIPELINE_CLI_DIR, 'pytest', '-v'],
  },
  {
    name: 'workflow-syntax',
    command: UV_BIN,
    args: [
      'run',
      '--offline',
      '--project',
      PIPELINE_CLI_DIR,
      'python',
      '-B',
      '-m',
      'py_compile',
      path.join(REPO_ROOT, 'pipeline/antigravity/workflows/phase_a_parallel_extract.py'),
      path.join(REPO_ROOT, 'pipeline/antigravity/workflows/phase_b_c_parallel_build.py'),
    ],
  },
  {
    name: 'harness-hooks-parity',
    command: path.join(REPO_ROOT, 'node_modules/.bin/vitest'),
    args: ['run', '--maxWorkers=1', 'tests/architecture/harness-hooks.test.mjs'],
    env: { TMPDIR: '/tmp' },
  },
  {
    name: 'reference-duel-cli-gate',
    runInProcess: verifyReferenceDuelCliStatusAndCopyright,
  },
  ...(SKIP_M1
    ? []
    : [
        {
          name: 'verify:m1',
          command: 'node',
          args: [path.join(REPO_ROOT, 'scripts/verify-m1.mjs')],
        },
      ]),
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
  if (typeof stage.runInProcess === 'function') {
    stage.runInProcess();
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    console.log(
      `\n[verify:m2] >>> Running stage "${stage.name}": ${stage.command} ${stage.args.join(' ')}`,
    );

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
        console.log(`[verify:m2] <<< Stage "${stage.name}" passed (${elapsedSec}s)`);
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
    console.error(`\n[verify:m2] Received ${signal}, cleaning up active child processes...`);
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
      console.log(`\n[verify:m2] ALL ${STAGES.length} STAGES PASSED (${totalSec}s)`);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`\n[verify:m2] FAILED: ${message}`);
    process.exitCode = 1;
  } finally {
    await cleanupActiveChild('SIGTERM');
    uninstallSignals();
  }
}

await main();
