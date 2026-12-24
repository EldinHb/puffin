import { defineConfig } from '@playwright/test';

// Every test has its own data folder and engine, so they can run side by side.
export default defineConfig({
  testDir: 'tests/app',
  projects: [
    { name: 'app', testMatch: '*.spec.ts', testIgnore: 'speed.spec.ts' },
    // Measures time, so it runs alone, after the others. What is slow because something else on the
    // computer took over is quick the next time; what is really slow is so three times.
    { name: 'speed', testMatch: 'speed.spec.ts', workers: 1, retries: 2, dependencies: ['app'] },
  ],
  fullyParallel: true,
  workers: 6,
  // A busy computer makes everything slower, which is no fault. What may not be slow is measured in speed.spec.ts.
  timeout: 60_000,
  reporter: 'list',
});
