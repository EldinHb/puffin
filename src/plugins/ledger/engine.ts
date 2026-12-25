import type { EnginePlugin } from '../../plugin-api/index.ts';
import { Manifest } from '../../protocol/index.ts';
import about from './plugin.json' with { type: 'json' };

/** A folder like that of any other theme, which only comes with Puffin. */
export const ledger: EnginePlugin = { manifest: Manifest.parse(about), contract: { calls: {}, topics: {} }, start: () => ({ calls: {}, topics: {}, stop() {} }) };
