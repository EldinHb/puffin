import { defineConfig } from '@playwright/test';

// `npm run test:packaged`: the app that `npm run package` made, not the source. It has a folder of its own for what it
// keeps of a failure, so that a run of it leaves that of the app tests.
export default defineConfig({
  testDir: 'tests/packaged',
  outputDir: 'test-results/packaged',
  workers: 1,
  timeout: 120_000, // The first start of a fresh program can be slow, where the system checks it first.
  reporter: 'list',
});
