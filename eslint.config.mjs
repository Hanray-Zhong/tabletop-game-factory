import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/node_modules/**',
      '**/.venv/**',
      '**/test-results/**',
      '**/playwright-report/**',
      '.superpowers/**',
    ],
  },
  ...tseslint.configs.recommended,
  {
    files: ['games/*/rules/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'react',
              message: 'Rules layer must remain UI-framework-agnostic (no react).',
            },
            {
              name: 'react-dom',
              message: 'Rules layer must remain UI-framework-agnostic (no react-dom).',
            },
            {
              name: '@factory/asset-manager',
              message: 'Rules layer must not depend on @factory/asset-manager.',
            },
            {
              name: '@factory/portal',
              message: 'Rules layer must not depend on @factory/portal.',
            },
          ],
          patterns: [
            {
              group: ['react/*', 'react-dom/*', '@factory/asset-manager/*', '@factory/portal/*'],
              message: 'Rules layer must remain pure and cannot import UI, asset, or portal subpaths.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['games/*/app/**/*.{ts,tsx}', 'games/*/prototype/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'node:fs',
              message: 'App and prototype layers must not import node:fs directly.',
            },
            {
              name: 'node:fs/promises',
              message: 'App and prototype layers must not import node:fs/promises directly.',
            },
            {
              name: 'fs',
              message: 'App and prototype layers must not import fs directly.',
            },
          ],
          patterns: [
            {
              group: ['**/rules/kb/**', '**/rules/kb/*', 'games/*/rules/kb/**'],
              message: 'App and prototype layers must not import private rules/kb files.',
            },
            {
              group: [
                '*.png',
                '*.jpg',
                '*.jpeg',
                '*.webp',
                '*.gif',
                '*.pdf',
                '**/*.png',
                '**/*.jpg',
                '**/*.jpeg',
                '**/*.webp',
                '**/*.gif',
                '**/*.pdf',
              ],
              message:
                'Direct static image/PDF imports are forbidden; resolve assets through @factory/asset-manager.',
            },
          ],
        },
      ],
    },
  },
);
