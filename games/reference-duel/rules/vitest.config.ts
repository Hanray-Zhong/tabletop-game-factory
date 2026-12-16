import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: '@game/reference-duel-rules',
    include: ['tests/**/*.test.ts'],
  },
});
