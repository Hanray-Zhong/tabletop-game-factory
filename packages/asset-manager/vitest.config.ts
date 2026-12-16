import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: '@factory/asset-manager',
    environment: 'jsdom',
    include: ['tests/**/*.test.{ts,tsx}'],
  },
});
