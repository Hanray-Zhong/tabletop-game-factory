import { describe, it, expect } from 'vitest';
import { ESLint } from 'eslint';

const createEslint = () => new ESLint({ overrideConfigFile: 'eslint.config.mjs' });

function expectRestrictedImport(result, context) {
  expect(result.errorCount, `${context}: expected at least one lint error`).toBeGreaterThan(0);
  expect(
    result.messages.some((m) => m.ruleId === 'no-restricted-imports'),
    `${context}: expected no-restricted-imports rule violation, got ${JSON.stringify(result.messages)}`,
  ).toBe(true);
}

describe('Three-layer ESLint boundary rules', () => {
  it('rejects React import inside a game rules layer', async () => {
    const eslint = createEslint();
    const [result] = await eslint.lintText(
      `import React from 'react';\nexport const x = React;\n`,
      { filePath: 'games/sample/rules/src/engine.ts' },
    );
    expectRestrictedImport(result, 'react in rules layer');
  });

  it('rejects react-dom, @factory/asset-manager, and @factory/portal inside a game rules layer', async () => {
    const eslint = createEslint();
    for (const pkg of ['react-dom', '@factory/asset-manager', '@factory/portal']) {
      const [result] = await eslint.lintText(
        `import mod from '${pkg}';\nexport const x = mod;\n`,
        { filePath: 'games/sample/rules/src/index.ts' },
      );
      expectRestrictedImport(result, `${pkg} in rules layer`);
    }
  });

  it('rejects raw static image, pdf, and 3D asset imports (including Vite query suffixes) inside a game app layer', async () => {
    const eslint = createEslint();
    const [result] = await eslint.lintText(
      `import img from './card.png';\nexport const x = img;\n`,
      { filePath: 'games/sample/app/src/CardView.tsx' },
    );
    expectRestrictedImport(result, './card.png in app layer');

    for (const assetPath of [
      '../assets/bg.jpg',
      './icon.jpeg',
      '@/assets/hero.webp',
      './anim.gif',
      './rulebook.pdf',
      './card.png?url',
      '../assets/manual.pdf?raw',
      './sprite.webp?inline',
      './pawn.glb',
      '../models/board.gltf',
      './studio.hdr?url',
      '../env/sky.exr?raw',
    ]) {
      const [assetResult] = await eslint.lintText(
        `import asset from '${assetPath}';\nexport const x = asset;\n`,
        { filePath: 'games/sample/app/src/Panel.tsx' },
      );
      expectRestrictedImport(assetResult, `${assetPath} in app layer`);
    }
  });

  it('rejects static image/pdf, node:fs, and rules/kb (bare and subpaths) inside game app and prototype layers', async () => {
    const eslint = createEslint();
    const targets = [
      'games/sample/app/src/Screen.tsx',
      'games/sample/prototype/src/Board.tsx',
    ];
    const forbiddenImports = [
      'node:fs',
      '../../rules/kb',
      '../../rules/kb/manual.json',
      'games/sample/rules/kb',
      'games/sample/rules/kb/chunks.json',
      './sprite.png',
      './card.png?url',
    ];

    for (const filePath of targets) {
      for (const spec of forbiddenImports) {
        const [result] = await eslint.lintText(
          `import item from '${spec}';\nexport const x = item;\n`,
          { filePath },
        );
        expectRestrictedImport(result, `${spec} in ${filePath}`);
      }
    }
  });

  it('rejects static image/pdf/3D imports across packages/*/src/** and games/*/*/** (portal, assets, rules)', async () => {
    const eslint = createEslint();
    const targets = [
      ['packages/portal/src/foo.tsx', './logo.png'],
      ['packages/portal/src/scene.tsx', './table.glb'],
      ['packages/asset-manager/src/bar.tsx', '../img/banner.webp?url'],
      ['games/sample/assets/src/index.ts', './card.jpg'],
      ['games/sample/assets/src/env.ts', './studio.hdr'],
      ['games/sample/rules/src/index.ts', './badge.png?raw'],
      ['games/sample/rules/src/mesh.ts', './token.gltf'],
    ];

    for (const [filePath, spec] of targets) {
      const [result] = await eslint.lintText(
        `import asset from '${spec}';\nexport const x = asset;\n`,
        { filePath },
      );
      expectRestrictedImport(result, `${spec} in ${filePath}`);
    }
  });

  it('ignores .worktrees/**, data/**, and inputs/** while linting packages/** sources', async () => {
    const eslint = createEslint();
    expect(await eslint.isPathIgnored('.worktrees/feat-x/packages/core/src/index.ts')).toBe(true);
    expect(await eslint.isPathIgnored('data/factory.db')).toBe(true);
    expect(await eslint.isPathIgnored('inputs/demo/rulebook.ts')).toBe(true);
    expect(await eslint.isPathIgnored('packages/core/src/index.ts')).toBe(false);
  });

  it('allows valid cross-layer imports such as react, @factory/asset-manager, and rules/src in app layer', async () => {
    const eslint = createEslint();
    const [result] = await eslint.lintText(
      `import React from 'react';\nimport { createAssetResolver } from '@factory/asset-manager';\nimport { createEngine } from '../../rules/src/index';\nexport const x = { React, createAssetResolver, createEngine };\n`,
      { filePath: 'games/sample/app/src/App.tsx' },
    );
    expect(result.errorCount).toBe(0);
  });
});
