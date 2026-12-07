import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // soak-тесты гоняют минуты синтетического звука, стандартных 5 с им мало.
    testTimeout: 180_000,
  },
});
