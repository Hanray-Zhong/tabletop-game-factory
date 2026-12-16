import { describe, it, expect } from 'vitest';
import { ESLint } from 'eslint';

const createEslint = () => new ESLint({ overrideConfigFile: 'eslint.config.mjs' });

describe('Three-layer ESLint boundary rules', () => {
  it('rejects React import inside a game rules layer', async () => {
    const eslint = createEslint();
    const [result] = await eslint.lintText(
      `import React from 'react';\nexport const x = React;\n`,
      { filePath: 'games/sample/rules/src/engine.ts' },
    );
    expect(result.errorCount).toBeGreaterThan(0);
  });

  it('rejects react-dom, @factory/asset-manager, and @factory/portal inside a game rules layer', async () => {
    const eslint = createEslint();
    for (const pkg of ['react-dom', '@factory/asset-manager', '@factory/portal']) {
      const [result] = await eslint.lintText(
        `import mod from '${pkg}';\nexport const x = mod;\n`,
        { filePath: 'games/sample/rules/src/index.ts' },
      );
      expect(result.errorCount, `expected ${pkg} to be rejected in rules layer`).toBeGreaterThan(0);
    }
  });

  it('rejects raw static image and pdf imports inside a game app layer', async () => {
    const eslint = createEslint();
    const [result] = await eslint.lintText(
      `import img from './card.png';\nexport const x = img;\n`,
      { filePath: 'games/sample/app/src/CardView.tsx' },
    );
    expect(result.errorCount).toBeGreaterThan(0);

    for (const assetPath of [
      '../assets/bg.jpg',
      './icon.jpeg',
      '@/assets/hero.webp',
      './anim.gif',
      './rulebook.pdf',
    ]) {
      const [assetResult] = await eslint.lintText(
        `import asset from '${assetPath}';\nexport const x = asset;\n`,
        { filePath: 'games/sample/app/src/Panel.tsx' },
      );
      expect(assetResult.errorCount, `expected ${assetPath} to be rejected in app layer`).toBeGreaterThan(0);
    }
  });

  it('rejects static image/pdf, node:fs, and rules/kb imports inside game app and prototype layers', async () => {
    const eslint = createEslint();
    const targets = [
      'games/sample/app/src/Screen.tsx',
      'games/sample/prototype/src/Board.tsx',
    ];
    const forbiddenImports = [
      'node:fs',
      '../../rules/kb/manual.json',
      'games/sample/rules/kb/chunks.json',
      './sprite.png',
    ];

    for (const filePath of targets) {
      for (const spec of forbiddenImports) {
        const [result] = await eslint.lintText(
          `import item from '${spec}';\nexport const x = item;\n`,
          { filePath },
        );
        expect(result.errorCount, `expected ${spec} to be rejected in ${filePath}`).toBeGreaterThan(0);
      }
    }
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
