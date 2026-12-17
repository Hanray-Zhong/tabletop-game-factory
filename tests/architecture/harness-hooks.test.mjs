import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { evaluateStopPayload } from '../../.agents/hooks/stop-process-guard.mjs';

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

  it('requires docs/standards/browser-playtest-spec.md to cover all 6 scenario families and P0-P3 levels', () => {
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
    ]) {
      expect(specText, `${specPath} must define scenario family ${family}`).toContain(family);
    }

    for (const level of ['P0', 'P1', 'P2', 'P3', 'PASS', 'PASS_WITH_SUGGESTIONS', 'FAIL']) {
      expect(specText, `${specPath} must define severity/verdict ${level}`).toContain(level);
    }
  });

  it('requires .agents/skills/browser-playtest/SKILL.md with valid frontmatter, explicit-auth rule, and <= 180 lines', () => {
    const skillPath = '.agents/skills/browser-playtest/SKILL.md';
    expect(fs.existsSync(skillPath), `${skillPath} must exist`).toBe(true);
    const skillText = fs.readFileSync(skillPath, 'utf8');

    const fmMatch = skillText.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    expect(fmMatch, `${skillPath} must contain YAML frontmatter`).not.toBeNull();
    expect(fmMatch[1]).toMatch(/^name:\s*browser-playtest\s*$/m);
    expect(fmMatch[1]).toMatch(/^description:\s*.+/m);
    expect(skillText).toMatch(/默认禁用/);
    expect(skillText).toMatch(/显式.*授权|明确.*授权/);

    const physicalLines = skillText.replace(/\r?\n$/, '').split(/\r?\n/);
    expect(physicalLines.length).toBeLessThanOrEqual(180);
  });

  it('resolves all relative Markdown links across docs/standards/*.md and .agents/skills/browser-playtest/SKILL.md', () => {
    const markdownFiles = [
      ...fs
        .readdirSync('docs/standards')
        .filter((name) => name.endsWith('.md'))
        .map((name) => path.posix.join('docs/standards', name)),
      '.agents/skills/browser-playtest/SKILL.md',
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
      /(?:\b(?:steam|epic\s+games|itch\.io|boardgamearena|bga|tabletopia|tabletop\s+simulator|roll20|foundry\s*vtt|magic:\s*the\s*gathering|mtg|hearthstone|slay\s+the\s+spire|gloomhaven|catan|carcassonne|wingspan|terraforming\s+mars|scythe|arkham|dominion|splendor|azul|monopoly|warhammer|yu-gi-oh|pokemon|dungeons\s*&\s*dragons|d&d)\b|万智牌|炉石传说|杀戮尖塔|卡坦岛|幽港迷城|展翅翱翔|火星改造|大富翁|三国杀|游戏王|宝可梦|战锤|桌游模拟器|桌游竞技场)/i;

    const listMd = (dir) =>
      fs.existsSync(dir)
        ? fs
            .readdirSync(dir)
            .filter((name) => name.endsWith('.md'))
            .map((name) => path.posix.join(dir, name))
        : [];
    const subDomainAgents = [
      ...(fs.existsSync('games/AGENTS.md') ? ['games/AGENTS.md'] : []),
      ...fs
        .readdirSync('packages', { withFileTypes: true })
        .filter((d) => d.isDirectory() && fs.existsSync(path.posix.join('packages', d.name, 'AGENTS.md')))
        .map((d) => path.posix.join('packages', d.name, 'AGENTS.md')),
    ];
    const issueTemplates = fs
      .readdirSync('.github/ISSUE_TEMPLATE')
      .filter((name) => name.endsWith('.yml'))
      .map((name) => path.posix.join('.github/ISSUE_TEMPLATE', name));

    const standardsDocs = listMd('docs/standards');
    expect(standardsDocs).toContain('docs/standards/browser-playtest-spec.md');

    const checkedCommercialFiles = [
      'AGENTS.md',
      ...subDomainAgents,
      'CHANGELOG.md',
      '.github/pull_request_template.md',
      ...issueTemplates,
      ...standardsDocs,
      '.agents/skills/browser-playtest/SKILL.md',
      'docs/superpowers/specs/2026-12-16-m1.1-game-feel-and-decoupling-design.md',
      'docs/superpowers/plans/2026-12-16-m1.1-game-feel-and-decoupling.md',
      'docs/superpowers/specs/2026-12-17-m1.2-browser-playtest-and-logging-design.md',
      'docs/superpowers/plans/2026-12-17-m1.2-browser-playtest-and-logging.md',
    ];

    for (const docPath of checkedCommercialFiles) {
      const content = fs.readFileSync(docPath, 'utf8');
      expect(content, `${docPath} must not mention commercial games or storefronts`).not.toMatch(
        commercialNameRe,
      );
    }

    const checkedNoPersonalPathFiles = [
      'AGENTS.md',
      'CHANGELOG.md',
      ...standardsDocs,
      '.agents/skills/browser-playtest/SKILL.md',
      ...listMd('docs/superpowers/specs'),
      ...listMd('docs/superpowers/plans'),
    ];

    for (const docPath of checkedNoPersonalPathFiles) {
      const content = fs.readFileSync(docPath, 'utf8');
      expect(content, `${docPath} must not contain personal file:///Users/ paths`).not.toMatch(
        /file:\/\/\/Users\//,
      );
    }
  });
});
