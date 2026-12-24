import { defineConfig } from '@playwright/test';

// Every test has its own data folder and engine, so they can run side by side.
export default defineConfig({
  testDir: 'tests/app',
  projects: [
    { name: 'app', testMatch: '*.spec.ts', testIgnore: 'speed.spec.ts' },
    // Measures time, so it runs alone, after the others. Never more than one try: that could hide what became slow.
    { name: 'speed', testMatch: 'speed.spec.ts', workers: 1, dependencies: ['app'] },
  ],
  fullyParallel: true,
  workers: 6,
  // A busy computer makes everything slower, which is no fault. What may not be slow is measured in speed.spec.ts.
  timeout: 60_000,
  reporter: 'list',
});
