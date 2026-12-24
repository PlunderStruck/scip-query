import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    globalSetup: ['tests/support/build-cli.ts'],
    setupFiles: ['tests/support/setup.ts'],
    // Properties index many small projects.
    testTimeout: 600_000,
  },
});
