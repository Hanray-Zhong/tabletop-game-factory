import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function runHook(script, payload) {
  const res = spawnSync('node', [script], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
  });
  expect(res.status, `hook ${script} exited with ${res.status}: ${res.stderr}`).toBe(0);
  return JSON.parse(res.stdout);
}

describe('Antigravity native harness hooks', () => {
  it('configures .agents/hooks.json with native grouped PreToolUse and flat Stop schemas', () => {
    const raw = fs.readFileSync('.agents/hooks.json', 'utf8');
    const config = JSON.parse(raw);

    expect(Object.keys(config)).toEqual(['write-guard', 'git-guard', 'stop-process-guard']);

    expect(config['write-guard'].PreToolUse).toEqual([
      {
        matcher: 'write_file|edit_file',
        hooks: [{ type: 'command', command: 'node ./hooks/write-guard.mjs', timeout: 10 }],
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

  it('denies writing binary image or PDF directly into games/ or packages/', () => {
    for (const targetPath of [
      '/repo/games/demo/app/card.png',
      '/repo/games/demo/assets/bg.jpg',
      '/repo/games/demo/assets/art.webp',
      '/repo/packages/portal/public/manual.pdf',
      '/repo/packages/asset-kit/icon.gif',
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

  it('denies staging inputs/, *.local.*, or *.sqlite via git add and allows safe commands', () => {
    for (const cmd of [
      'git add inputs/game1/rulebook.pdf',
      'git add games/demo/rules/kb/de-theme-map.local.json',
      'git add games/demo/rules/kb/index.local.sqlite',
      'git status && git add inputs/demo/cards.png',
    ]) {
      const out = runHook('.agents/hooks/git-guard.mjs', {
        hookEventName: 'PreToolUse',
        toolCall: { name: 'run_command', args: { CommandLine: cmd } },
      });
      expect(out.decision, `expected deny for ${cmd}`).toBe('deny');
    }

    for (const cmd of ['git add packages/core/src/index.ts', 'pnpm test', 'git status --short']) {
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
});
