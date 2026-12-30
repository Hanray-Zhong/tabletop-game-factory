import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { evaluateStopPayload } from '../../.agents/hooks/stop-process-guard.mjs';
import {
  computeAppHash,
  computePrototypeHash,
  computeSpecHash,
  evaluatePipelineGatePayload,
} from '../../.agents/hooks/pipeline-gate-guard.mjs';
import { runDocSyncChecks } from '../../scripts/check-doc-sync.mjs';

function resolveExecutableOnPath(binName) {
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, binName);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // Skip inaccessible or missing PATH entries (e.g. restricted sandbox dirs)
    }
  }
  return binName;
}

function runHook(script, payload, envOverrides = {}) {
  const res = spawnSync('node', [script], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    env: { ...process.env, ...envOverrides },
  });
  expect(res.status, `hook ${script} exited with ${res.status}: ${res.stderr}`).toBe(0);
  return JSON.parse(res.stdout);
}

describe('Antigravity native harness hooks', () => {
  it('configures .agents/hooks.json with native grouped PreToolUse and flat Stop schemas', () => {
    const raw = fs.readFileSync('.agents/hooks.json', 'utf8');
    const config = JSON.parse(raw);

    expect(Object.keys(config)).toEqual([
      'write-guard',
      'pipeline-gate-guard',
      'git-guard',
      'stop-process-guard',
    ]);

    expect(config['write-guard'].PreToolUse).toEqual([
      {
        matcher: 'write_file|edit_file',
        hooks: [{ type: 'command', command: 'node ./hooks/write-guard.mjs', timeout: 10 }],
      },
    ]);

    expect(config['pipeline-gate-guard'].PreToolUse).toEqual([
      {
        matcher: 'write_file|edit_file',
        hooks: [{ type: 'command', command: 'node ./hooks/pipeline-gate-guard.mjs', timeout: 10 }],
      },
    ]);

    expect(config['git-guard'].PreToolUse).toEqual([
      {
        matcher: 'run_command',
        hooks: [{ type: 'command', command: 'node ./hooks/git-guard.mjs', timeout: 10 }],
      },
    ]);

    expect(config['stop-process-guard'].Stop).toEqual([
      { type: 'command', command: 'node ./hooks/stop-process-guard.mjs', timeout: 10 },
    ]);
  });

  it('denies writing binary image, PDF, or 3D asset files directly into games/ or packages/', () => {
    for (const targetPath of [
      '/repo/games/demo/app/card.png',
      '/repo/games/demo/assets/bg.jpg',
      '/repo/games/demo/assets/art.webp',
      '/repo/packages/portal/public/manual.pdf',
      '/repo/packages/asset-kit/icon.gif',
      '/repo/games/demo/app/pawn.glb',
      '/repo/games/demo/assets/board.gltf',
      '/repo/packages/portal/public/studio.hdr',
      '/repo/games/demo/app/env.exr',
      '/repo/games/demo/assets/scan.tif',
      '/repo/games/demo/assets/scan.tiff',
      '/repo/games/demo/app/bgm.mp3',
      '/repo/games/demo/app/sfx.wav',
      '/repo/games/demo/assets/pack.tgp',
      '/repo/games/demo/app/mod.tgm',
    ]) {
      const out = runHook('.agents/hooks/write-guard.mjs', {
        hookEventName: 'PreToolUse',
        toolCall: { name: 'write_file', args: { Path: targetPath, Content: 'x' } },
      });
      expect(out.decision, `expected deny for ${targetPath}`).toBe('deny');
      expect(typeof out.reason).toBe('string');
      expect(out.reason.length).toBeGreaterThan(0);
    }
  });

  it('denies writing handwritten source file over 500 physical lines', () => {
    const out = runHook('.agents/hooks/write-guard.mjs', {
      hookEventName: 'PreToolUse',
      toolCall: {
        name: 'write_file',
        args: { Path: '/repo/packages/core/src/big.ts', Content: 'a\n'.repeat(505) },
      },
    });
    expect(out.decision).toBe('deny');
  });

  it('denies edit_file that pushes a handwritten source file over 500 physical lines', () => {
    const outSingle = runHook('.agents/hooks/write-guard.mjs', {
      hookEventName: 'PreToolUse',
      toolCall: {
        name: 'edit_file',
        args: {
          Path: '/repo/games/demo/rules/src/engine.ts',
          Target: 'placeholder',
          Replacement: 'const line = 1;\n'.repeat(505),
        },
      },
    });
    expect(outSingle.decision).toBe('deny');

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-edit-'));
    try {
      const fakeRepoFile = path.join(tmpDir, 'packages', 'core', 'src', 'existing.ts');
      fs.mkdirSync(path.dirname(fakeRepoFile), { recursive: true });
      fs.writeFileSync(fakeRepoFile, 'const x = 1;\n'.repeat(490), 'utf8');

      const outEdits = runHook('.agents/hooks/write-guard.mjs', {
        hookEventName: 'PreToolUse',
        toolCall: {
          name: 'edit_file',
          args: {
            Path: fakeRepoFile,
            Edits: [{ Target: 'const x = 1;', Replacement: 'const x = 1;\n'.repeat(20) }],
          },
        },
      });
      expect(outEdits.decision).toBe('deny');

      // Multi-occurrence replacement (mirrors Antigravity edit_file replacing every occurrence):
      // 450 lines + 5 occurrences of '// MARKER' replaced by 12 lines each => 505 lines (> 500 -> deny).
      const multiFile = path.join(tmpDir, 'packages', 'core', 'src', 'multi.ts');
      const multiContent = `${'const keep = 1;\n'.repeat(445)}${'// MARKER\n'.repeat(5)}`;
      fs.writeFileSync(multiFile, multiContent, 'utf8');

      const outMultiDeny = runHook('.agents/hooks/write-guard.mjs', {
        hookEventName: 'PreToolUse',
        toolCall: {
          name: 'edit_file',
          args: {
            Path: multiFile,
            Target: '// MARKER',
            Replacement: 'const expanded = true;\n'.repeat(12).trimEnd(),
          },
        },
      });
      expect(outMultiDeny.decision).toBe('deny');

      // Safe edit_file staying <= 500 lines and empty Target guard
      const outSafeEdit = runHook('.agents/hooks/write-guard.mjs', {
        hookEventName: 'PreToolUse',
        toolCall: {
          name: 'edit_file',
          args: {
            Path: multiFile,
            Target: '// MARKER',
            Replacement: '// DONE',
          },
        },
      });
      expect(outSafeEdit).toEqual({ decision: 'allow' });

      const outEmptyTarget = runHook('.agents/hooks/write-guard.mjs', {
        hookEventName: 'PreToolUse',
        toolCall: {
          name: 'edit_file',
          args: {
            Path: multiFile,
            Target: '',
            Replacement: 'const x = 1;\n'.repeat(20),
          },
        },
      });
      expect(outEmptyTarget).toEqual({ decision: 'allow' });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('denies writing or editing source files that reference inputs/, *.local.*, or *.sqlite', () => {
    const forbiddenCases = [
      {
        name: 'write_file',
        args: {
          Path: '/repo/games/demo/app/src/Loader.ts',
          Content: "const raw = '../../../inputs/demo/rulebook.pdf';\n",
        },
      },
      {
        name: 'edit_file',
        args: {
          Path: '/repo/packages/core/src/db.ts',
          Target: 'null',
          Replacement: "'./index.local.sqlite'",
        },
      },
      {
        name: 'write_file',
        args: {
          Path: '/repo/games/demo/rules/src/terms.ts',
          Content: "import map from './de-theme-map.local.json';\n",
        },
      },
    ];

    for (const toolCall of forbiddenCases) {
      const out = runHook('.agents/hooks/write-guard.mjs', {
        hookEventName: 'PreToolUse',
        toolCall,
      });
      expect(out.decision, `expected deny for ${toolCall.args.Path}`).toBe('deny');
    }
  });

  it('allows valid writes, edits, tests, docs, and config files over 500 lines', () => {
    const allowedCases = [
      {
        name: 'write_file',
        args: { Path: '/repo/packages/core/src/index.ts', Content: 'export const ok = true;\n' },
      },
      {
        name: 'write_file',
        args: { Path: '/repo/packages/core/tests/fuzz.test.ts', Content: 'it("x", () => {});\n'.repeat(550) },
      },
      {
        name: 'write_file',
        args: { Path: '/repo/games/demo/rules/src/engine.spec.ts', Content: 'expect(1).toBe(1);\n'.repeat(550) },
      },
      {
        name: 'write_file',
        args: { Path: '/repo/docs/architecture.md', Content: 'line\n'.repeat(600) },
      },
      {
        name: 'write_file',
        args: { Path: '/repo/games/demo/assets/slots.json', Content: '{"a":1}\n'.repeat(600) },
      },
      {
        name: 'edit_file',
        args: {
          Path: '/repo/packages/core/src/index.ts',
          Target: 'ok = false',
          Replacement: 'ok = true',
        },
      },
    ];

    for (const toolCall of allowedCases) {
      const out = runHook('.agents/hooks/write-guard.mjs', {
        hookEventName: 'PreToolUse',
        toolCall,
      });
      expect(out, `expected allow for ${toolCall.args.Path}`).toEqual({ decision: 'allow' });
    }
  });

  it('enforces the 500-line limit on pipeline/cli/src/** handwritten Python sources while exempting tests', () => {
    const denyWrite = runHook('.agents/hooks/write-guard.mjs', {
      hookEventName: 'PreToolUse',
      toolCall: {
        name: 'write_file',
        args: {
          Path: '/repo/pipeline/cli/src/tgf_pipeline/oversized.py',
          Content: 'x = 1\n'.repeat(501),
        },
      },
    });
    expect(denyWrite.decision).toBe('deny');
    expect(denyWrite.reason).toContain('501');

    const allowWrite = runHook('.agents/hooks/write-guard.mjs', {
      hookEventName: 'PreToolUse',
      toolCall: {
        name: 'write_file',
        args: {
          Path: '/repo/pipeline/cli/src/tgf_pipeline/compact.py',
          Content: 'x = 1\n'.repeat(500),
        },
      },
    });
    expect(allowWrite).toEqual({ decision: 'allow' });

    const allowTest = runHook('.agents/hooks/write-guard.mjs', {
      hookEventName: 'PreToolUse',
      toolCall: {
        name: 'write_file',
        args: {
          Path: '/repo/pipeline/cli/tests/test_large.py',
          Content: 'assert True\n'.repeat(600),
        },
      },
    });
    expect(allowTest).toEqual({ decision: 'allow' });
  });

  it('enforces pipeline-gate-guard tamper protection, dual approval locks, drift checks, and halt lockouts', () => {
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'pipeline-gate-guard-'));
    try {
      const gameId = 'demo-game';
      const gameRoot = path.join(tmpRepo, 'games', gameId);
      const writeText = (rel, text) => {
        const full = path.join(gameRoot, rel);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, text, 'utf8');
      };

      writeText('rules/kb/clauses.json', '{"gameId":"demo-game","clauses":[]}\n');
      writeText('rules/kb/ambiguities.json', '{"gameId":"demo-game","items":[]}\n');
      writeText('assets/slots.json', '{"gameId":"demo-game","slots":[]}\n');
      writeText('prototype/src/index.ts', 'export const proto = 1;\n');
      writeText('app/src/index.ts', 'export const app = 1;\n');

      const invokeGate = (name, targetPath, cwd = tmpRepo) =>
        runHook('.agents/hooks/pipeline-gate-guard.mjs', {
          hookEventName: 'PreToolUse',
          cwd,
          toolCall: { name, args: { Path: targetPath, Content: 'export {};\n' } },
        });

      // Rule 1: Direct write/edit to .pipeline-state.json is ALWAYS denied (absolute, relative, traversal)
      for (const toolName of ['write_file', 'edit_file']) {
        for (const stateTarget of [
          path.join(gameRoot, '.pipeline-state.json'),
          `games/${gameId}/.pipeline-state.json`,
          `games/${gameId}/approval/../.pipeline-state.json`,
        ]) {
          const out = invokeGate(toolName, stateTarget);
          expect(out.decision, `expected deny for ${toolName} ${stateTarget}`).toBe('deny');
          expect(out.reason).toContain('tgf-pipeline');
        }
      }

      // Non-gated paths & outside games/<id>/ are allowed before Gate #1 / Gate #2
      for (const allowedTarget of [
        `games/${gameId}/rules/kb/clauses.json`,
        `games/${gameId}/assets/slots.json`,
        `games/${gameId}/approval/phase-a-review.md`,
        `games/${gameId}/prototype/src/index.ts`,
        'games/AGENTS.md',
        'packages/core/src/index.ts',
      ]) {
        expect(invokeGate('write_file', allowedTarget), `expected allow for ${allowedTarget}`).toEqual({
          decision: 'allow',
        });
      }

      // Rule 3 & 4: Without .pipeline-state.json, rules/src/** and app/** are denied
      expect(invokeGate('write_file', `games/${gameId}/rules/src/engine.ts`).decision).toBe('deny');
      expect(invokeGate('write_file', `games/${gameId}/app/src/index.ts`).decision).toBe('deny');
      expect(invokeGate('edit_file', `games/${gameId}/app/package.json`).decision).toBe('deny');

      // Unapproved Gate #1 denies rules/src/**
      const statePath = path.join(gameRoot, '.pipeline-state.json');
      const writeState = (obj) => fs.writeFileSync(statePath, `${JSON.stringify(obj, null, 2)}\n`, 'utf8');
      writeState({
        schemaVersion: 1,
        gameId,
        phase: 'A',
        gate1: { approved: false, specHash: null },
        gate2: { approved: false, prototypeHash: null },
        fixLoop: { halted: false },
      });
      expect(invokeGate('write_file', `games/${gameId}/rules/src/engine.ts`).decision).toBe('deny');

      // Valid Gate #1 allows rules/src/** while STILL denying app/** before Gate #2
      const specHash = computeSpecHash(gameRoot);
      const protoHash = computePrototypeHash(gameRoot);
      writeState({
        schemaVersion: 1,
        gameId,
        phase: 'B',
        gate1: { approved: true, specHash },
        gate2: { approved: false, prototypeHash: null },
        fixLoop: { halted: false },
      });
      expect(invokeGate('write_file', `games/${gameId}/rules/src/engine.ts`)).toEqual({ decision: 'allow' });
      expect(invokeGate('edit_file', `games/${gameId}/app/src/index.ts`).decision).toBe('deny');

      // Drifted specHash denies rules/src/**
      writeText('rules/kb/clauses.json', '{"gameId":"demo-game","clauses":[{"id":"C1"}]}\n');
      const specDriftOut = invokeGate('write_file', `games/${gameId}/rules/src/engine.ts`);
      expect(specDriftOut.decision).toBe('deny');
      expect(specDriftOut.reason).toMatch(/specHash drift/i);

      // Re-lock Gate #1 + approve Gate #2 -> allows both rules/src/** and app/**
      const refreshedSpecHash = computeSpecHash(gameRoot);
      writeState({
        schemaVersion: 1,
        gameId,
        phase: 'C2',
        gate1: { approved: true, specHash: refreshedSpecHash },
        gate2: { approved: true, prototypeHash: protoHash },
        fixLoop: { halted: false },
      });
      expect(invokeGate('write_file', `games/${gameId}/rules/src/engine.ts`)).toEqual({ decision: 'allow' });
      expect(invokeGate('write_file', `games/${gameId}/app/src/index.ts`)).toEqual({ decision: 'allow' });

      // Drifted prototypeHash denies app/** while rules/src/** remains allowed
      writeText('prototype/src/index.ts', 'export const proto = 2;\n');
      const protoDriftOut = invokeGate('write_file', `games/${gameId}/app/src/index.ts`);
      expect(protoDriftOut.decision).toBe('deny');
      expect(protoDriftOut.reason).toMatch(/prototypeHash drift/i);
      expect(invokeGate('write_file', `games/${gameId}/rules/src/engine.ts`)).toEqual({ decision: 'allow' });

      // Drifted specHash also denies app/** even when prototypeHash matches
      const refreshedProtoHash = computePrototypeHash(gameRoot);
      writeState({
        schemaVersion: 1,
        gameId,
        phase: 'C2',
        gate1: { approved: true, specHash: refreshedSpecHash },
        gate2: { approved: true, prototypeHash: refreshedProtoHash },
        fixLoop: { halted: false },
      });
      writeText('assets/slots.json', '{"gameId":"demo-game","slots":[{"slotId":"S1"}]}\n');
      const appSpecDriftOut = invokeGate('write_file', `games/${gameId}/app/src/index.ts`);
      expect(appSpecDriftOut.decision).toBe('deny');
      expect(appSpecDriftOut.reason).toMatch(/specHash drift/i);

      // Rule 2: fixLoop.halted === true denies ANY write inside games/<id>/**
      const latestSpecHash = computeSpecHash(gameRoot);
      writeState({
        schemaVersion: 1,
        gameId,
        phase: 'C2',
        gate1: { approved: true, specHash: latestSpecHash },
        gate2: { approved: true, prototypeHash: refreshedProtoHash },
        fixLoop: { halted: true, haltedReason: 'consecutive same failures (2)' },
      });
      for (const haltedTarget of [
        `games/${gameId}/rules/kb/clauses.json`,
        `games/${gameId}/assets/slots.json`,
        `games/${gameId}/prototype/src/index.ts`,
        `games/${gameId}/rules/src/engine.ts`,
        `games/${gameId}/app/src/index.ts`,
      ]) {
        const out = invokeGate('write_file', haltedTarget);
        expect(out.decision, `expected halt deny for ${haltedTarget}`).toBe('deny');
        expect(out.reason).toContain('reset-fix-loop');
      }

      // Malformed .pipeline-state.json fails closed
      fs.writeFileSync(statePath, '{not valid json', 'utf8');
      expect(invokeGate('write_file', `games/${gameId}/rules/src/engine.ts`).decision).toBe('deny');
      expect(invokeGate('write_file', `games/${gameId}/app/src/index.ts`).decision).toBe('deny');

      // LF normalization, ignored dirs/files, AppleDouble, and symlink skipping parity checks
      // Also cross-verify with Python tgf-pipeline hash on the synthetic game with CRLF & code-point sorting
      fs.writeFileSync(path.join(tmpRepo, 'pnpm-workspace.yaml'), 'packages:\n  - games/*/*\n', 'utf8');
      fs.writeFileSync(path.join(tmpRepo, 'AGENTS.md'), '# synthetic\n', 'utf8');
      writeText('prototype/src/Z_file.ts', 'line1\r\nline2\r\n');
      writeText('prototype/src/a_file.ts', 'line1\nline2\n');
      const baselineProtoHash = computePrototypeHash(gameRoot);
      writeText('prototype/src/Z_file.ts', 'line1\nline2\n');
      expect(computePrototypeHash(gameRoot)).toBe(baselineProtoHash);
      // Restore CRLF and add ignored/symlinked files and directories before cross-checking Python
      writeText('prototype/src/Z_file.ts', 'line1\r\nline2\r\n');
      writeText('prototype/src/dist/ignored.js', 'console.log(1);\n');
      writeText('prototype/src/.DS_Store', 'junk');
      writeText('prototype/src/._appledouble.ts', 'junk');
      fs.symlinkSync(
        path.join(gameRoot, 'prototype/src/a_file.ts'),
        path.join(gameRoot, 'prototype/src/link_file.ts'),
      );
      fs.symlinkSync(
        path.join(gameRoot, 'app/src'),
        path.join(gameRoot, 'prototype/src/link_dir'),
      );
      expect(computePrototypeHash(gameRoot)).toBe(baselineProtoHash);

      // Case-insensitive and symlink bypass attempts MUST be blocked
      const rulesDir = path.join(gameRoot, 'rules/src');
      fs.mkdirSync(rulesDir, { recursive: true });
      const protoSymlink = path.join(gameRoot, 'prototype/link-to-rules-src');
      fs.symlinkSync(rulesDir, protoSymlink);
      const externalSymlink = path.join(tmpRepo, 'shortcut-to-rules');
      fs.symlinkSync(rulesDir, externalSymlink);
      // Write an unapproved state (resetting gate1) to verify bypass attempts are caught
      const savedStateText = fs.readFileSync(path.join(gameRoot, '.pipeline-state.json'), 'utf8');
      fs.writeFileSync(
        path.join(gameRoot, '.pipeline-state.json'),
        JSON.stringify({ schemaVersion: 1, gameId, phase: 'A', gate1: { approved: false }, gate2: { approved: false }, fixLoop: { halted: false } }),
      );
      for (const bypassPath of [
        `games/${gameId}/RULES/src/engine.ts`,
        `Games/${gameId}/rules/src/engine.ts`,
        `games/${gameId}/App/src/index.ts`,
        `games/${gameId}/.Pipeline-State.json`,
        `games/${gameId}/prototype/link-to-rules-src/engine.ts`,
        path.join(externalSymlink, 'engine.ts'),
      ]) {
        const bypassOut = evaluatePipelineGatePayload({
          hookEventName: 'PreToolUse',
          cwd: tmpRepo,
          toolCall: { name: 'write_file', args: { Path: bypassPath, Content: 'x' } },
        });
        expect(bypassOut.decision, `expected deny for bypass path ${bypassPath}`).toBe('deny');
      }
      fs.writeFileSync(path.join(gameRoot, '.pipeline-state.json'), savedStateText);
      fs.unlinkSync(protoSymlink);
      fs.unlinkSync(externalSymlink);

      const venvCliBin = path.resolve(process.cwd(), 'pipeline/cli/.venv/bin/tgf-pipeline');
      const useVenvBin = fs.existsSync(venvCliBin);
      const synthPyRes = spawnSync(
        useVenvBin ? venvCliBin : resolveExecutableOnPath('uv'),
        useVenvBin
          ? ['--repo-root', tmpRepo, 'hash', '--game', gameId, '--json']
          : [
              'run',
              '--offline',
              '--project',
              'pipeline/cli',
              'tgf-pipeline',
              '--repo-root',
              tmpRepo,
              'hash',
              '--game',
              gameId,
              '--json',
            ],
        { cwd: process.cwd(), encoding: 'utf8', timeout: 25_000 },
      );
      expect(
        synthPyRes.status,
        `synthetic tgf-pipeline hash failed: ${synthPyRes.stderr || synthPyRes.error?.message}`,
      ).toBe(0);
      const synthPyHashes = JSON.parse(synthPyRes.stdout);
      expect(computeSpecHash(gameRoot)).toBe(synthPyHashes.specHash);
      expect(computePrototypeHash(gameRoot)).toBe(synthPyHashes.prototypeHash);
      expect(computeAppHash(gameRoot)).toBe(synthPyHashes.appHash);
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  }, 30_000);

  it('matches Python tgf-pipeline SHA-256 hashes bit-for-bit on games/reference-duel and validates its approved state', () => {
    const venvCliBin = path.resolve(process.cwd(), 'pipeline/cli/.venv/bin/tgf-pipeline');
    const useVenvBin = fs.existsSync(venvCliBin);
    const pyRes = spawnSync(
      useVenvBin ? venvCliBin : resolveExecutableOnPath('uv'),
      useVenvBin
        ? ['hash', '--game', 'reference-duel', '--json']
        : ['run', '--offline', '--project', 'pipeline/cli', 'tgf-pipeline', 'hash', '--game', 'reference-duel', '--json'],
      { cwd: process.cwd(), encoding: 'utf8', timeout: 25_000 },
    );
    expect(pyRes.status, `tgf-pipeline hash failed: ${pyRes.stderr || pyRes.error?.message}`).toBe(0);
    const pyHashes = JSON.parse(pyRes.stdout);

    const refGameDir = path.resolve(process.cwd(), 'games/reference-duel');
    expect(computeSpecHash(refGameDir)).toBe(pyHashes.specHash);
    expect(computePrototypeHash(refGameDir)).toBe(pyHashes.prototypeHash);
    expect(computeAppHash(refGameDir)).toBe(pyHashes.appHash);

    // Approved games/reference-duel/.pipeline-state.json allows editing rules/src and app/src,
    // while still blocking direct mutation of .pipeline-state.json
    expect(
      evaluatePipelineGatePayload({
        hookEventName: 'PreToolUse',
        cwd: process.cwd(),
        toolCall: {
          name: 'edit_file',
          args: { Path: 'games/reference-duel/rules/src/engine.ts', Target: 'a', Replacement: 'b' },
        },
      }),
    ).toEqual({ decision: 'allow' });

    expect(
      runHook('.agents/hooks/pipeline-gate-guard.mjs', {
        hookEventName: 'PreToolUse',
        cwd: process.cwd(),
        toolCall: {
          name: 'edit_file',
          args: {
            Path: path.resolve(process.cwd(), 'games/reference-duel/app/src/index.ts'),
            Target: 'a',
            Replacement: 'b',
          },
        },
      }),
    ).toEqual({ decision: 'allow' });

    expect(
      runHook('.agents/hooks/pipeline-gate-guard.mjs', {
        hookEventName: 'PreToolUse',
        cwd: process.cwd(),
        toolCall: {
          name: 'edit_file',
          args: { Path: 'games/reference-duel/.pipeline-state.json', Target: 'a', Replacement: 'b' },
        },
      }).decision,
    ).toBe('deny');
  }, 30_000);

  it('denies staging inputs/, data/, .worktrees/, *.local.*, or *.sqlite via git add and allows safe commands', () => {
    for (const cmd of [
      'git add inputs/game1/rulebook.pdf',
      'git add inputs README.md',
      'git -c color.ui=false add inputs/a.pdf',
      '/opt/homebrew/bin/git --no-pager -C /repo add inputs',
      'git add games/demo/rules/kb/de-theme-map.local.json',
      'git add games/demo/rules/kb/index.local.sqlite',
      'git status && git add inputs/demo/cards.png',
      'git add data/factory.local.sqlite',
      'git add data/users.json',
      'git add data/logs/server-2026-12-17.jsonl',
      'git add data/logs/client-2026-12-17.jsonl',
      'git add data',
      'git add .worktrees/x',
      'git add .worktrees',
      'git add packs/my-game.tgp',
      'git add mods/my-game.tgm',
      'git push --force origin feat/demo',
      'git push -f origin feat/demo',
      'git push -uf origin feat/demo',
      'git push -fu origin feat/demo',
      'git push --force-with-lease origin feat/demo',
      'git push --mirror origin',
      'git push origin +main',
      'git push origin +feat/demo',
      'git push origin +refs/heads/main',
      'git push origin main',
      'git push -u origin HEAD:main',
      'git push origin HEAD:"main"',
      'git push origin ma"in"',
      "git push origin 'ma''in'",
      'git push origin :main',
      'git push origin refs/heads/master',
      'git push "--force" origin feat/demo',
      'git push "-f" origin feat/demo',
      '(git push origin main)',
      'echo $(git push origin main)',
      'echo `git push origin main`',
      '"git" push origin main',
      'git --literal-pathspecs push origin main',
      'git -C "/tmp/my repo" push origin main',
      'true&git push origin main',
      'git reset --hard HEAD~1',
      'git reset "--hard" HEAD~1',
      'git clean -fd',
      'git clean "-fd"',
      'git clean --force',
    ]) {
      const out = runHook('.agents/hooks/git-guard.mjs', {
        hookEventName: 'PreToolUse',
        toolCall: { name: 'run_command', args: { CommandLine: cmd } },
      });
      expect(out.decision, `expected deny for ${cmd}`).toBe('deny');
    }

    for (const cmd of [
      'git add packages/core/src/index.ts',
      'git -c color.ui=false add packages/core/src/index.ts',
      'git add docs/standards/ai-workflow-spec.md',
      'git -C /repo/.worktrees/feat-m1.1-platform-upgrade add packages/core/src/index.ts',
      'git push -u origin feat/workflow-hardening',
      'git push origin game/70f3b686',
      'git push -u origin fix/maintain-ui',
      'git commit -m "fix: prevent git push origin main and git push --force"',
      'gh issue create --title "[Feature]: demo" --body "Do not run git add inputs/ or git push -f"',
      'gh pr create --title "harden git-guard" --body "Blocks git push --force and git reset --hard"',
      'gh pr merge 1 --squash',
      'pnpm test',
      'git status --short',
    ]) {
      const out = runHook('.agents/hooks/git-guard.mjs', {
        hookEventName: 'PreToolUse',
        toolCall: { name: 'run_command', args: { CommandLine: cmd } },
      });
      expect(out).toEqual({ decision: 'allow' });
    }
  });

  it('allows Stop immediately when continuationActive is true and allows clean workspaces', () => {
    const outContinue = runHook('.agents/hooks/stop-process-guard.mjs', {
      hookEventName: 'Stop',
      continuationActive: true,
      cwd: process.cwd(),
    });
    expect(outContinue).toEqual({ decision: 'allow' });

    const outClean = runHook('.agents/hooks/stop-process-guard.mjs', {
      hookEventName: 'Stop',
      continuationActive: false,
      cwd: '/tmp/nonexistent-workspace-xyz-99999',
    });
    expect(outClean).toEqual({ decision: 'allow' });
  });

  it('returns continue when lingering packages/server or vite matches cwd and allow otherwise', () => {
    const workspace = '/Users/dev/workspace/tabletop-game-factory';

    const serverOut = evaluateStopPayload(
      { hookEventName: 'Stop', continuationActive: false, cwd: workspace },
      `43210 node ${workspace}/packages/server/dist/index.js\n`,
    );
    expect(serverOut.decision).toBe('continue');
    expect(serverOut.reason).toContain('PID 43210');

    const viteOut = evaluateStopPayload(
      { hookEventName: 'Stop', continuationActive: false, cwd: workspace },
      `54321 node ${workspace}/node_modules/.bin/vite --port 5173\n`,
    );
    expect(viteOut.decision).toBe('continue');
    expect(viteOut.reason).toContain('PID 54321');

    const nonMatchingOut = evaluateStopPayload(
      { hookEventName: 'Stop', continuationActive: false, cwd: workspace },
      [
        `11111 node ${workspace}/node_modules/.bin/vitest run`,
        '22222 node /other/repo/packages/server/dist/index.js',
      ].join('\n'),
      () => null,
    );
    expect(nonMatchingOut).toEqual({ decision: 'allow' });

    const relativeMatchOut = evaluateStopPayload(
      { hookEventName: 'Stop', continuationActive: false, cwd: workspace },
      '77777 node packages/server/dist/cli.js\n',
      (pid) => (pid === 77777 ? workspace : null),
    );
    expect(relativeMatchOut.decision).toBe('continue');
    expect(relativeMatchOut.reason).toContain('PID 77777');

    const relativeSubdirViteOut = evaluateStopPayload(
      { hookEventName: 'Stop', continuationActive: false, cwd: workspace },
      '88888 /opt/homebrew/bin/node ./node_modules/.bin/vite --port 4173\n',
      (pid) => (pid === 88888 ? `${workspace}/packages/portal` : null),
    );
    expect(relativeSubdirViteOut.decision).toBe('continue');
    expect(relativeSubdirViteOut.reason).toContain('PID 88888');

    const relativeOtherRepoOut = evaluateStopPayload(
      { hookEventName: 'Stop', continuationActive: false, cwd: workspace },
      '99999 node packages/server/dist/cli.js\n',
      () => '/other/repo',
    );
    expect(relativeOtherRepoOut).toEqual({ decision: 'allow' });

    const relativeUnresolvedOut = evaluateStopPayload(
      { hookEventName: 'Stop', continuationActive: false, cwd: workspace },
      '99998 node packages/server/dist/cli.js\n',
      () => null,
    );
    expect(relativeUnresolvedOut).toEqual({ decision: 'allow' });

    // Active background `tgf-pipeline` -> `playwright` -> `packages/server` child is NOT lingering
    const activeGateChildOut = evaluateStopPayload(
      { hookEventName: 'Stop', continuationActive: false, cwd: workspace },
      [
        `40001 1 python ${workspace}/pipeline/cli/.venv/bin/tgf-pipeline run-gate --stage C1`,
        `40002 40001 node ${workspace}/node_modules/.bin/playwright test`,
        `40003 40002 node ${workspace}/packages/server/dist/cli.js`,
      ].join('\n'),
    );
    expect(activeGateChildOut).toEqual({ decision: 'allow' });

    // Truly orphaned (`ppid=1`) packages/server IS still flagged as lingering
    const orphanServerOut = evaluateStopPayload(
      { hookEventName: 'Stop', continuationActive: false, cwd: workspace },
      `50001 1 node ${workspace}/packages/server/dist/cli.js\n`,
    );
    expect(orphanServerOut.decision).toBe('continue');
    expect(orphanServerOut.reason).toContain('PID 50001');

    // Full CLI invocation with a temporary stubbed `ps` binary on PATH
    const tmpBin = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-ps-stub-'));
    try {
      const stubPs = path.join(tmpBin, 'ps');
      fs.writeFileSync(
        stubPs,
        `#!/bin/sh\necho "999999 node ${workspace}/packages/server/src/index.ts"\n`,
        { mode: 0o755 },
      );
      const cliOut = runHook(
        '.agents/hooks/stop-process-guard.mjs',
        { hookEventName: 'Stop', continuationActive: false, cwd: workspace },
        { PATH: `${tmpBin}:${process.env.PATH}` },
      );
      expect(cliOut.decision).toBe('continue');
      expect(cliOut.reason).toContain('PID 999999');
    } finally {
      fs.rmSync(tmpBin, { recursive: true, force: true });
    }
  }, 15_000);

  it('keeps root AGENTS.md concise and scoped rules configured with model_decision trigger', () => {
    const agentsMd = fs.readFileSync('AGENTS.md', 'utf8');
    const lines = agentsMd.split(/\r?\n/);
    expect(lines.length).toBeLessThanOrEqual(150);
    expect(Buffer.byteLength(agentsMd, 'utf8')).toBeLessThan(6000);

    for (const rulePath of [
      '.agents/rules/copyright-and-detheming.md',
      '.agents/rules/three-layer-boundaries.md',
    ]) {
      const ruleText = fs.readFileSync(rulePath, 'utf8');
      expect(ruleText).toMatch(/^---\r?\n[\s\S]*?trigger:\s*model_decision[\s\S]*?description:\s*.+[\s\S]*?\r?\n---/);
    }
  });

  it('requires docs/standards/browser-playtest-spec.md to cover all 7 scenario families and P0-P3 levels', () => {
    const specPath = 'docs/standards/browser-playtest-spec.md';
    expect(fs.existsSync(specPath), `${specPath} must exist`).toBe(true);
    const specText = fs.readFileSync(specPath, 'utf8');

    for (const family of [
      'full-playthrough',
      'full-mechanics',
      'negative-boundaries',
      'seeded-fast-forward',
      'assets-and-viewports',
      'multiplayer-and-recovery',
      'guided-tutorial',
    ]) {
      expect(specText, `${specPath} must define scenario family ${family}`).toContain(family);
    }

    for (const level of ['P0', 'P1', 'P2', 'P3', 'PASS', 'PASS_WITH_SUGGESTIONS', 'FAIL']) {
      expect(specText, `${specPath} must define severity/verdict ${level}`).toContain(level);
    }
  });

  it('requires all 8 project skills and 18 workspace domain skills under .agents/skills/ with valid frontmatter, limits, and attribution', () => {
    const explicitAuthSkills = ['browser-playtest'];
    const autoPipelineSkills = [
      'tabletop-game-orchestrator',
      'raw-asset-intake',
      'rulebook-to-spec',
      'tabletop-rules-verifier',
      'tabletop-interactive-prototype',
      'asset-contract-and-mock',
      'tabletop-ui-smoke-test',
    ];
    const workspaceDomainSkills = [
      'pixijs-rendering',
      'phaser-core',
      'threejs-scene-setup',
      'threejs-gltf-loading',
      'threejs-materials-lighting',
      'card-game',
      'game-feel',
      'game-ui-ux',
      'camera-systems',
      'performance-optimization',
      'input-systems',
      'procedural-gen',
      'puzzle',
      'dialogue-systems',
      'audio-design',
      'shader-programming',
      'ai-behavior-trees-utility-ai',
      'game-ai',
    ];
    for (const skillName of [...explicitAuthSkills, ...autoPipelineSkills]) {
      const skillPath = `.agents/skills/${skillName}/SKILL.md`;
      expect(fs.existsSync(skillPath), `${skillPath} must exist`).toBe(true);
      const skillText = fs.readFileSync(skillPath, 'utf8');

      const fmMatch = skillText.match(/^---\r?\n([\s\S]*?)\r?\n---/);
      expect(fmMatch, `${skillPath} must contain YAML frontmatter`).not.toBeNull();
      expect(fmMatch[1]).toMatch(new RegExp(`^name:\\s*${skillName}\\s*$`, 'm'));
      expect(fmMatch[1]).toMatch(/^description:\s*.+/m);

      if (explicitAuthSkills.includes(skillName)) {
        expect(skillText).toMatch(/默认禁用/);
        expect(skillText).toMatch(/显式.*授权|明确.*授权/);
      } else {
        expect(skillText).toMatch(/自动启用/);
        expect(skillText).toContain('ai-workflow-spec.md');
      }

      const physicalLines = skillText.replace(/\r?\n$/, '').split(/\r?\n/);
      expect(physicalLines.length, `${skillPath} must be <= 180 lines`).toBeLessThanOrEqual(180);
    }

    for (const skillName of workspaceDomainSkills) {
      const skillPath = `.agents/skills/${skillName}/SKILL.md`;
      expect(fs.existsSync(skillPath), `${skillPath} must exist`).toBe(true);
      const skillText = fs.readFileSync(skillPath, 'utf8');
      const fmMatch = skillText.match(/^---\r?\n([\s\S]*?)\r?\n---/);
      expect(fmMatch, `${skillPath} must contain YAML frontmatter`).not.toBeNull();
      expect(fmMatch[1]).toMatch(new RegExp(`^name:\\s*${skillName}\\s*$`, 'm'));
      expect(fmMatch[1]).toMatch(/^description:\s*.+/m);
      expect(fmMatch[1]).toMatch(/^license:\s*Apache-2\.0\s*$/m);
      expect(fmMatch[1]).toMatch(/^\s*upstream:\s*gamedev-skills\/awesome-gamedev-agent-skills\s*$/m);
      expect(fmMatch[1]).toMatch(/^\s*tier:\s*workspace-domain\s*$/m);

      const physicalLines = skillText.replace(/\r?\n$/, '').split(/\r?\n/);
      expect(physicalLines.length, `${skillPath} must be <= 500 lines`).toBeLessThanOrEqual(500);
      const bodyBytes = Buffer.byteLength(skillText.slice(fmMatch[0].length), 'utf8');
      expect(bodyBytes, `${skillPath} body must be <= 24000 bytes`).toBeLessThanOrEqual(24000);
    }

    for (const attributionPath of [
      'THIRD_PARTY_NOTICES.md',
      'docs/third-party/awesome-gamedev-agent-skills/LICENSE',
      'docs/third-party/awesome-gamedev-agent-skills/NOTICE',
    ]) {
      expect(fs.existsSync(attributionPath), `${attributionPath} must exist`).toBe(true);
    }

    const workflowSpec = fs.readFileSync('docs/standards/ai-workflow-spec.md', 'utf8');
    for (const token of [
      'pixijs-rendering',
      'threejs-scene-setup',
      'card-game',
      'game-feel',
      'game-ui-ux',
      'input-systems',
      'procedural-gen',
      'puzzle',
      'dialogue-systems',
      'test-driven-development',
      'systematic-debugging',
      'verification-before-completion',
      'requesting-code-review',
      'receiving-code-review',
      'dispatching-parallel-agents',
      'run-workflow',
      '/browser',
      '/swarm',
      'public-1a',
      'private-mod',
      'pack-mod',
      'init-private-repo',
      'tabletop-game-orchestrator',
      'raw-asset-intake',
      'intake-scan',
    ]) {
      expect(workflowSpec, `ai-workflow-spec.md must list ${token}`).toContain(token);
    }

    // Public platform repo MUST NEVER commit any game declaring profile: "private-mod"
    for (const entry of fs.readdirSync('games', { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const stateFile = path.posix.join('games', entry.name, '.pipeline-state.json');
      if (!fs.existsSync(stateFile)) continue;
      const parsed = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      expect(
        parsed.profile ?? 'public-1a',
        `${stateFile} in public platform repo must remain public-1a`,
      ).toBe('public-1a');
    }

    const pipelineAgentsPath = 'pipeline/AGENTS.md';
    expect(fs.existsSync(pipelineAgentsPath), `${pipelineAgentsPath} must exist`).toBe(true);
    const pipelineAgentsLines = fs
      .readFileSync(pipelineAgentsPath, 'utf8')
      .replace(/\r?\n$/, '')
      .split(/\r?\n/);
    expect(pipelineAgentsLines.length, 'pipeline/AGENTS.md must be <= 80 lines').toBeLessThanOrEqual(
      80,
    );

    const c1Skill = fs.readFileSync('.agents/skills/tabletop-interactive-prototype/SKILL.md', 'utf8');
    expect(c1Skill).toContain('空间灰盒');
    expect(c1Skill).toContain('c1-screenshots');
    expect(c1Skill).toContain('127.0.0.1:3001');

    const gitSpec = fs.readFileSync('docs/standards/git-and-issue-workflow.md', 'utf8');
    expect(gitSpec).toContain('Worktree 里程碑强制本地提交检查点');
    expect(gitSpec).toContain('流水线任务前置追踪 Issue 与子 Issue 规范');
    expect(gitSpec).toContain('sub_issues');
  });

  it('resolves all relative Markdown links across docs/standards/*.md, skills, and workflow templates', () => {
    const skillDirs = fs
      .readdirSync('.agents/skills', { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
    const skillMdFiles = skillDirs.flatMap((name) => {
      const base = path.posix.join('.agents/skills', name);
      const refsDir = path.posix.join(base, 'references');
      const refFiles = fs.existsSync(refsDir)
        ? fs
            .readdirSync(refsDir)
            .filter((f) => f.endsWith('.md'))
            .map((f) => path.posix.join(refsDir, f))
        : [];
      return [path.posix.join(base, 'SKILL.md'), ...refFiles];
    });
    const markdownFiles = [
      'README.md',
      'AGENTS.md',
      'CONTRIBUTING.md',
      'SECURITY.md',
      'CODE_OF_CONDUCT.md',
      'THIRD_PARTY_NOTICES.md',
      ...(fs.existsSync('docs/guides')
        ? fs
            .readdirSync('docs/guides')
            .filter((name) => name.endsWith('.md'))
            .map((name) => path.posix.join('docs/guides', name))
        : []),
      ...fs
        .readdirSync('docs/standards')
        .filter((name) => name.endsWith('.md'))
        .map((name) => path.posix.join('docs/standards', name)),
      ...skillMdFiles,
      'pipeline/antigravity/workflows/README.md',
    ];

    const linkRe = /\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
    for (const filePath of markdownFiles) {
      const raw = fs.readFileSync(filePath, 'utf8');
      const withoutFences = raw.replace(/^```[\s\S]*?^```/gm, '');
      let match;
      let linkCount = 0;
      while ((match = linkRe.exec(withoutFences)) !== null) {
        const target = match[1];
        if (/^(?:https?:|mailto:|#)/i.test(target)) continue;
        const cleanTarget = target.split('#')[0];
        if (!cleanTarget) continue;
        linkCount += 1;
        const resolved = path.resolve(path.dirname(filePath), cleanTarget);
        expect(
          fs.existsSync(resolved),
          `${filePath} has broken relative link "${target}"`,
        ).toBe(true);
      }
      if (
        filePath === 'docs/standards/browser-playtest-spec.md' ||
        filePath === '.agents/skills/browser-playtest/SKILL.md'
      ) {
        expect(linkCount, `${filePath} should have relative links verified`).toBeGreaterThan(0);
      }
    }
  });

  it('keeps standards docs, skills, AGENTS, CHANGELOG, templates, and M1.1/M1.2 specs/plans strictly free of commercial names and personal paths', () => {
    const commercialNameRe =
      /(?:(?<![a-z0-9])steam(?![a-z0-9])|\b(?:epic\s+games|itch\.io|boardgamearena|bga|tabletopia|tabletop\s+simulator|roll20|foundry\s*vtt|magic:\s*the\s*gathering|mtg|hearthstone|slay\s+the\s+spire|balatro|candy\s*crush|picross|baba\s+is\s+you|gloomhaven|catan|carcassonne|wingspan|terraforming\s+mars|scythe|arkham|dominion|splendor|azul|monopoly|warhammer|yu-gi-oh|pokemon|dungeons\s*&\s*dragons|d&d)\b|万智牌|炉石传说|杀戮尖塔|卡坦岛|幽港迷城|展翅翱翔|火星改造|大富翁|三国杀|游戏王|宝可梦|战锤|桌游模拟器|桌游竞技场)/i;

    const listMd = (dir) =>
      fs.existsSync(dir)
        ? fs
            .readdirSync(dir)
            .filter((name) => name.endsWith('.md'))
            .map((name) => path.posix.join(dir, name))
        : [];
    const subDomainAgents = [
      ...(fs.existsSync('games/AGENTS.md') ? ['games/AGENTS.md'] : []),
      ...(fs.existsSync('pipeline/AGENTS.md') ? ['pipeline/AGENTS.md'] : []),
      ...fs
        .readdirSync('packages', { withFileTypes: true })
        .filter((d) => d.isDirectory() && fs.existsSync(path.posix.join('packages', d.name, 'AGENTS.md')))
        .map((d) => path.posix.join('packages', d.name, 'AGENTS.md')),
    ];
    const allSkillMdFiles = fs
      .readdirSync('.agents/skills', { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .flatMap((d) => {
        const base = path.posix.join('.agents/skills', d.name);
        const refsDir = path.posix.join(base, 'references');
        const refs = fs.existsSync(refsDir)
          ? fs
              .readdirSync(refsDir)
              .filter((f) => f.endsWith('.md'))
              .map((f) => path.posix.join(refsDir, f))
          : [];
        return [path.posix.join(base, 'SKILL.md'), ...refs];
      });
    const workflowFiles = fs.existsSync('pipeline/antigravity/workflows')
      ? fs
          .readdirSync('pipeline/antigravity/workflows')
          .filter((f) => f.endsWith('.md') || f.endsWith('.py'))
          .map((f) => path.posix.join('pipeline/antigravity/workflows', f))
      : [];
    const issueTemplates = fs
      .readdirSync('.github/ISSUE_TEMPLATE')
      .filter((name) => name.endsWith('.yml'))
      .map((name) => path.posix.join('.github/ISSUE_TEMPLATE', name));

    const standardsDocs = listMd('docs/standards');
    const guidesDocs = listMd('docs/guides');
    expect(standardsDocs).toContain('docs/standards/browser-playtest-spec.md');
    expect(guidesDocs).toContain('docs/guides/quickstart-dialogue.md');

    const checkedCommercialFiles = [
      'README.md',
      'CONTRIBUTING.md',
      'SECURITY.md',
      'CODE_OF_CONDUCT.md',
      'THIRD_PARTY_NOTICES.md',
      'AGENTS.md',
      ...subDomainAgents,
      'CHANGELOG.md',
      '.github/pull_request_template.md',
      ...issueTemplates,
      ...guidesDocs,
      ...standardsDocs,
      ...allSkillMdFiles,
      ...workflowFiles,
      'docs/superpowers/specs/2026-12-16-m1.1-game-feel-and-decoupling-design.md',
      'docs/superpowers/plans/2026-12-16-m1.1-game-feel-and-decoupling.md',
      'docs/superpowers/specs/2026-12-17-m1.2-browser-playtest-and-logging-design.md',
      'docs/superpowers/plans/2026-12-17-m1.2-browser-playtest-and-logging.md',
      'docs/superpowers/specs/2026-12-17-m2.1-pipeline-foundation-design.md',
    ];

    for (const docPath of checkedCommercialFiles) {
      const content = fs.readFileSync(docPath, 'utf8');
      expect(content, `${docPath} must not mention commercial games or storefronts`).not.toMatch(
        commercialNameRe,
      );
    }

    const checkedNoPersonalPathFiles = [
      'README.md',
      'CONTRIBUTING.md',
      'SECURITY.md',
      'CODE_OF_CONDUCT.md',
      'THIRD_PARTY_NOTICES.md',
      'AGENTS.md',
      ...subDomainAgents,
      'CHANGELOG.md',
      ...guidesDocs,
      ...standardsDocs,
      ...allSkillMdFiles,
      ...workflowFiles,
      ...listMd('docs/superpowers/specs'),
      ...listMd('docs/superpowers/plans'),
    ];

    for (const docPath of checkedNoPersonalPathFiles) {
      const content = fs.readFileSync(docPath, 'utf8');
      expect(content, `${docPath} must not contain personal /Users/ paths`).not.toMatch(
        /(?:file:\/\/\/Users\/|\/Users\/(?!alice\b|dev\b|demo\b|example\b|user\b)[A-Za-z0-9._-]+)/,
      );
    }

    expect(fs.existsSync('LICENSE'), 'LICENSE must exist').toBe(true);
    expect(fs.readFileSync('LICENSE', 'utf8')).toContain('MIT License');
  });

  it('passes scripts/check-doc-sync.mjs on live repo and flags drifted README or invalid pnpm scripts', () => {
    const liveResult = runDocSyncChecks(process.cwd());
    expect(liveResult.errors).toEqual([]);
    expect(liveResult.passed).toBe(true);
    expect(liveResult.checks.autoSkills).toContain('tabletop-game-orchestrator');
    expect(liveResult.checks.explicitSkills).toEqual(['browser-playtest']);
    expect(liveResult.checks.domainSkills).toHaveLength(18);
    expect(liveResult.checks.domainSkills).toEqual(
      expect.arrayContaining([
        'card-game',
        'pixijs-rendering',
        'input-systems',
        'procedural-gen',
        'puzzle',
        'dialogue-systems',
      ]),
    );

    // Negative test: copy minimal synced repo into tmp and inject README drift + bogus pnpm command
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-sync-neg-'));
    try {
      const copyFile = (rel) => {
        const dst = path.join(tmpRepo, rel);
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.copyFileSync(path.resolve(rel), dst);
      };
      const copyDir = (rel) => {
        fs.cpSync(path.resolve(rel), path.join(tmpRepo, rel), { recursive: true });
      };
      for (const rel of [
        'README.md',
        'AGENTS.md',
        'package.json',
        'CONTRIBUTING.md',
        'SECURITY.md',
        'CODE_OF_CONDUCT.md',
        'THIRD_PARTY_NOTICES.md',
        'LICENSE',
        'CHANGELOG.md',
        '.github/pull_request_template.md',
        'pipeline/AGENTS.md',
        'games/AGENTS.md',
      ]) {
        copyFile(rel);
      }
      copyDir('.agents');
      copyDir('docs/guides');
      copyDir('docs/standards');
      copyDir('docs/third-party');
      copyDir('pipeline/antigravity/workflows');
      copyDir('scripts');

      // Inject regressions into tmp README.md (stale claim, bogus pnpm script, bogus pnpm run)
      const readmePath = path.join(tmpRepo, 'README.md');
      const mutated = fs
        .readFileSync(readmePath, 'utf8')
        .replace(/7 个自动启用流水线 Skills/g, '6 个按需显式授权领域 Skills')
        .concat('\n```bash\npnpm nonexistent-script-xyz\npnpm run nonexistent-run-abc\n```\n');
      fs.writeFileSync(readmePath, mutated, 'utf8');

      const badResult = runDocSyncChecks(tmpRepo);
      expect(badResult.passed).toBe(false);
      expect(badResult.errors.some((e) => e.includes('stale/contradictory'))).toBe(true);
      expect(badResult.errors.some((e) => e.includes('nonexistent-script-xyz'))).toBe(true);
      expect(badResult.errors.some((e) => e.includes('nonexistent-run-abc'))).toBe(true);
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });
});
