import type { EngineHalf } from '../../plugin-api/index.ts';
import { board as contract, manifest } from './contract.ts';

/** Nothing of it runs in the engine: teams work the same without it. */
export const boardPlugin = {
  manifest,
  contract,
  start: (): EngineHalf<typeof contract> => ({ calls: {}, topics: {}, stop: () => {} }),
};
