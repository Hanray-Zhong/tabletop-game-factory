import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PIPELINE_CLI_DIR = path.join(REPO_ROOT, 'pipeline', 'cli');
const PIPELINE_WORKFLOWS_DIR = path.join(REPO_ROOT, 'pipeline', 'antigravity', 'workflows');
const VENV_CLI_BIN = path.join(PIPELINE_CLI_DIR, '.venv', 'bin', 'tgf-pipeline');
// Strictly larger than verify-m1.mjs (4_000ms) so nested verify:m1 can finish cleaning up child groups.
const GRACEFUL_CLEANUP_TIMEOUT_MS = 10_000;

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

function ensurePythonEnv() {
  const startedAt = Date.now();
  console.log('\n[verify:m2] >>> Running stage "python-env"');
  if (fs.existsSync(VENV_CLI_BIN)) {
    const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(2);
    console.log(`[verify:m2] <<< Stage "python-env" passed (${elapsedSec}s) [reused existing .venv]`);
    return;
  }

  const res = spawnSync(
    UV_BIN,
    ['--no-python-downloads', 'sync', '--offline', '--frozen', '--project', PIPELINE_CLI_DIR],
    {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout: 60_000,
    },
  );
  if (res.error || res.status !== 0) {
    const detail = res.error?.message ?? (res.stderr || res.stdout || `exit ${String(res.status)}`);
    throw new Error(
      `Offline Python .venv bootstrap failed (${detail.trim()}). ` +
        'Run `uv --no-python-downloads sync --project pipeline/cli` once with network access to populate the local uv cache.',
    );
  }
  const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(2);
  console.log(`[verify:m2] <<< Stage "python-env" passed (${elapsedSec}s) [bootstrapped .venv offline]`);
}

function verifyReferenceDuelCliStatusAndCopyright() {
  const startedAt = Date.now();
  console.log('\n[verify:m2] >>> Running stage "reference-duel-cli-gate"');

  const runCliJson = (subArgs) => {
    const useVenvBin = fs.existsSync(VENV_CLI_BIN);
    const cmd = useVenvBin ? VENV_CLI_BIN : UV_BIN;
    const args = useVenvBin
      ? ['--repo-root', REPO_ROOT, ...subArgs, '--json']
      : [
          'run',
          '--offline',
          '--no-sync',
          '--project',
          PIPELINE_CLI_DIR,
          'tgf-pipeline',
          '--repo-root',
          REPO_ROOT,
          ...subArgs,
          '--json',
        ];
    const res = spawnSync(cmd, args, {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout: 30_000,
    });
    if (res.error || res.status !== 0) {
      const detail = res.error?.message ?? (res.stderr || res.stdout || `exit ${String(res.status)}`);
      throw new Error(`tgf-pipeline ${subArgs.join(' ')} failed: ${detail.trim()}`);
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
  if (
    status.halted !== false ||
    status.openAmbiguitiesCount !== 0 ||
    !Array.isArray(status.specErrors) ||
    status.specErrors.length > 0
  ) {
    throw new Error(
      `reference-duel pipeline status unexpected: halted=${String(status.halted)}, ` +
        `openAmbiguities=${String(status.openAmbiguitiesCount)}, specErrors=${JSON.stringify(status.specErrors)}`,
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
const AST_SYNTAX_SCRIPT =
  'import ast, pathlib, sys; [compile(pathlib.Path(p).read_text(encoding="utf-8"), p, "exec", flags=ast.PyCF_ONLY_AST | ast.PyCF_ALLOW_TOP_LEVEL_AWAIT) for p in sys.argv[1:]]';

const STAGES = [
  {
    name: 'python-env',
    runInProcess: ensurePythonEnv,
  },
  {
    name: 'python-lint',
    command: UV_BIN,
    args: [
      'run',
      '--offline',
      '--no-sync',
      '--project',
      PIPELINE_CLI_DIR,
      'ruff',
      'check',
      PIPELINE_CLI_DIR,
      PIPELINE_WORKFLOWS_DIR,
    ],
  },
  {
    name: 'python-tests',
    command: UV_BIN,
    args: ['run', '--offline', '--no-sync', '--directory', PIPELINE_CLI_DIR, 'pytest', '-v'],
  },
  {
    name: 'workflow-syntax',
    command: UV_BIN,
    args: [
      'run',
      '--offline',
      '--no-sync',
      '--project',
      PIPELINE_CLI_DIR,
      'python',
      '-B',
      '-c',
      AST_SYNTAX_SCRIPT,
      path.join(PIPELINE_WORKFLOWS_DIR, 'intake_localize.py'),
      path.join(PIPELINE_WORKFLOWS_DIR, 'phase_a_parallel_extract.py'),
      path.join(PIPELINE_WORKFLOWS_DIR, 'phase_b_c_parallel_build.py'),
    ],
  },
  {
    name: 'doc-sync',
    command: 'node',
    args: [path.join(REPO_ROOT, 'scripts/check-doc-sync.mjs')],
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
