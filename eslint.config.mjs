import tseslint from 'typescript-eslint';

const STATIC_ASSET_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'pdf', 'glb', 'gltf', 'hdr', 'exr'];
const STATIC_ASSET_PATTERNS = STATIC_ASSET_EXTENSIONS.flatMap((ext) => [
  `*.${ext}`,
  `**/*.${ext}`,
  `*.${ext}?*`,
  `**/*.${ext}?*`,
]);
const STATIC_ASSET_RESTRICTION = {
  group: STATIC_ASSET_PATTERNS,
  message:
    'Direct static image/PDF/3D-asset imports are forbidden; resolve assets through @factory/asset-manager.',
};

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/node_modules/**',
      '**/.venv/**',
      '**/test-results/**',
      '**/playwright-report/**',
      '.superpowers/**',
      '.worktrees/**',
      'data/**',
      'inputs/**',
    ],
  },
  ...tseslint.configs.recommended,
  {
    files: ['packages/*/src/**/*.{ts,tsx}', 'games/*/*/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [STATIC_ASSET_RESTRICTION],
        },
      ],
    },
  },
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
            STATIC_ASSET_RESTRICTION,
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
              group: [
                '**/rules/kb',
                '**/rules/kb/*',
                '**/rules/kb/**',
                'games/*/rules/kb',
                'games/*/rules/kb/**',
              ],
              message: 'App and prototype layers must not import private rules/kb files.',
            },
            STATIC_ASSET_RESTRICTION,
          ],
        },
      ],
    },
  },
);
