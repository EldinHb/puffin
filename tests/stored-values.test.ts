import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { DATA_VERSION } from '../src/engine/store.ts';
import { storedValues } from './stored-values.ts';

const FILE = join(import.meta.dirname, 'stored-values.json');

test('who adds a kind or a word to a stored record raises the data version', async () => {
  const now = { version: DATA_VERSION, values: storedValues() };
  const known = existsSync(FILE) ? (JSON.parse(readFileSync(FILE, 'utf8')) as typeof now) : { version: 0, values: {} };
  const added = Object.entries(now.values).flatMap(([path, words]) => words.split(' | ').filter((word) => !known.values[path]?.split(' | ').includes(word)).map((word) => `${path} = ${word}`));
  if (now.version <= known.version) expect(added, 'An older Puffin cannot read these, and would call the database damaged. Add a step to MIGRATIONS in src/engine/store.ts, an empty one when the tables stay as they are. Then run this test with -u.').toEqual([]);
  await expect(`${JSON.stringify(now, null, 2)}\n`).toMatchFileSnapshot(FILE);
});
