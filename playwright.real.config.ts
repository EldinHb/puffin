import { defineConfig } from '@playwright/test';

// Uses the real `claude` with your own login. Started by hand: npm run test:real
export default defineConfig({ testDir: 'tests/real', testMatch: '*.spec.ts', fullyParallel: true, workers: 6, timeout: 90_000, reporter: 'list' });
