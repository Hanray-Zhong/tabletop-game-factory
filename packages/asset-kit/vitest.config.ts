import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: '@factory/asset-kit',
    include: ['tests/**/*.test.ts'],
  },
});
