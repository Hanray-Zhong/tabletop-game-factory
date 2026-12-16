import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: '@factory/server',
    include: ['tests/**/*.test.ts'],
  },
});
