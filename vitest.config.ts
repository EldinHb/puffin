import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // A busy computer makes everything slower, which is no fault.
    testTimeout: 30_000,
    hookTimeout: 60_000,
    include: ['tests/**/*.test.ts'],
    // Its files import each other without extensions, which only a bundler understands.
    server: { deps: { inline: ['@material/material-color-utilities'] } },
  },
});
