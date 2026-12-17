import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'architecture',
          include: ['tests/architecture/**/*.test.{js,mjs,ts}'],
        },
      },
      'packages/*/vitest.config.ts',
      'games/*/*/vitest.config.ts',
    ],
  },
});
