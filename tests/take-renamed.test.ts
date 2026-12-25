import { renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { editAtEveryStep } from './take-edits.ts';

test('when the user puts another file in its place, as most editors do, at any step of Accept, that is kept', { timeout: 1_800_000 }, () => editAtEveryStep((at) => {
  writeFileSync(join(at, '.changed.swp'), 'saved just now\n');
  renameSync(join(at, '.changed.swp'), join(at, 'changed.txt'));
}));
