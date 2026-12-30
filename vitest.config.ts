import { configDefaults, defineConfig } from 'vitest/config';
import SlowFirst from './tests/sequencer.ts';
import { leftOut } from './tests/slow.ts';

export default defineConfig({
  test: {
    // A busy computer makes everything slower, which is no fault.
    testTimeout: 30_000,
    hookTimeout: 60_000,
    // Each file starts git many times, a few at once. More files side by side only wait for each other.
    maxWorkers: 8,
    sequence: { sequencer: SlowFirst },
    include: ['tests/**/*.test.ts'],
    exclude: [...configDefaults.exclude, ...leftOut(process.argv.slice(2))],
    setupFiles: ['tests/no-posting.ts'],
    // Its files import each other without extensions, which only a bundler understands.
    server: { deps: { inline: ['@material/material-color-utilities'] } },
  },
});
