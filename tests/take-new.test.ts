import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { forEach, withFaults } from './steps.ts';
import { doTake } from '../src/engine/take.ts';
import { commits, copy, problemOf, room, take, template, write } from './take-project.ts';

test('a new file of the user in the place of a new one of the agent stays, at any step', { timeout: 1_800_000 }, async () => {
  const name = 'new/ünïcode and\n.txt';
  const whole = join(room, 'whole-new');
  copy(template, whole);
  let count = 0;
  await withFaults({ onStep: () => void count++ }, () => doTake(take({ repository: whole })));
  const ends = new Set<string>();
  await forEach(count, async (at) => {
    const place = join(room, `new-${at}`);
    copy(template, place);
    let step = 0;
    let isTheirs = false;
    const onStep = () => {
      if (++step !== at || existsSync(join(place, name))) return;
      write(name, 'my own notes\n', place);
      isTheirs = true;
    };
    const { result } = await withFaults({ onStep }, () => problemOf(doTake(take({ repository: place }))));
    if (isTheirs) {
      expect(readFileSync(join(place, name), 'utf8'), `step ${at}`).toBe('my own notes\n');
      expect(result?.message, `step ${at}`).toContain('You have ');
      expect(readFileSync(join(place, '.git/refs/heads/main'), 'utf8').trim()).toBe(commits.from);
      expect(readFileSync(join(place, 'changed.txt'), 'utf8')).toBe('changed.txt\n');
    } else expect(result, `step ${at}`).toBeNull();
    ends.add(isTheirs ? 'theirs' : 'done');
    rmSync(place, { recursive: true });
  });
  expect(ends).toEqual(new Set(['theirs', 'done']));
});
