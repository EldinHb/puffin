import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // A busy computer makes everything slower, which is no fault.
    testTimeout: 30_000,
    hookTimeout: 60_000,
    // Each file starts git many times, a few at once. More files side by side only wait for each other.
    maxWorkers: 8,
    include: ['tests/**/*.test.ts'],
    setupFiles: ['tests/no-posting.ts'],
    // Its files import each other without extensions, which only a bundler understands.
    server: { deps: { inline: ['@material/material-color-utilities'] } },
  },
});
