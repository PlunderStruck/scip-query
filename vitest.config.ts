import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    // Properties index many small projects.
    testTimeout: 600_000,
  },
});
