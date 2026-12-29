import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { z } from 'zod';
import { offered, typeOf } from '../src/engine/studio-docs.ts';
import { files } from '../src/plugins/files/contract.ts';
import { git } from '../src/plugins/git/contract.ts';
import { search } from '../src/plugins/search/contract.ts';
import { Manifest, PLUGIN_API } from '../src/protocol/index.ts';

// The promise of the API (docs/plugins.md, section 7): all that a plugin from outside can write or ask is in one file.

const FILE = join(import.meta.dirname, 'plugin-api.json');
const shape = (type: z.ZodType, io: 'input' | 'output') => typeOf(z.toJSONSchema(type, { io, unrepresentable: 'any' }) as never).split('\n');

test('nothing that plugins use goes away or changes without somebody saying so, and what is new raises the version', async () => {
  const now = {
    version: PLUGIN_API,
    manifest: shape(Manifest, 'input'),
    calls: Object.fromEntries(offered({ files, git, search }).map(({ key, way, permission, params, gives }) => [key, { way, permission, takes: shape(params, 'input'), gives: shape(gives, 'output') }])),
  };
  const known = existsSync(FILE) ? (JSON.parse(readFileSync(FILE, 'utf8')) as typeof now) : { ...now, version: '', calls: {} };
  expect(Object.keys(known.calls).filter((key) => !(key in now.calls)), 'Plugins that use these stop working. Keep them for a year, with a warning of the checker.').toEqual([]);
  if (now.version === known.version) expect(Object.keys(now.calls).filter((key) => !(key in known.calls)), 'Raise PLUGIN_API in src/protocol/plugins.ts, so that a plugin can say that it needs these. Then run this test with -u.').toEqual([]);
  await expect(`${JSON.stringify(now, null, 2)}\n`).toMatchFileSnapshot(FILE);
});
