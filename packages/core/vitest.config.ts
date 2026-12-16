import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: '@factory/core',
    include: ['tests/**/*.test.ts'],
  },
});
