import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: '@game/reference-duel-assets',
    environment: 'jsdom',
    include: ['tests/**/*.test.{ts,tsx}'],
  },
});
