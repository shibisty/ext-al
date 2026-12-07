import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // soak tests run minutes of synthetic audio; the default 5 s is not enough.
    testTimeout: 180_000,
  },
});
