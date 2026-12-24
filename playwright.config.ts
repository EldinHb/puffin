import { defineConfig } from '@playwright/test';

// Every test has its own data folder and engine, so they can run side by side.
export default defineConfig({
  testDir: 'tests/app',
  testMatch: '*.spec.ts',
  fullyParallel: true,
  workers: 6,
  timeout: 30_000,
  reporter: 'list',
});
