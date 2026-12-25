import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { editAtEveryStep } from './take-edits.ts';

test('when the user saves in a file at any step of Accept, that is kept', { timeout: 1_800_000 }, () => editAtEveryStep((at) => writeFileSync(join(at, 'changed.txt'), 'saved just now\n')));
