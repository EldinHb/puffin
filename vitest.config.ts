import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    // Its files import each other without extensions, which only a bundler understands.
    server: { deps: { inline: ['@material/material-color-utilities'] } },
  },
});
