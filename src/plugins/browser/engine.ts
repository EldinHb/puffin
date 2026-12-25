import type { EnginePlugin } from '../../plugin-api/index.ts';
import { browser, manifest } from './contract.ts';

export const browserPlugin: EnginePlugin<typeof browser> = {
  manifest,
  contract: browser,
  start: (host) => ({ calls: { whose: async ({ port }) => ({ listens: await host.listener(port) }) }, topics: {}, stop() {} }),
};
