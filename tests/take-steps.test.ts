import { execFileSync } from 'node:child_process';
import { closeSync, existsSync, openSync, readFileSync, rmSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { forEach, someSteps, stepsOf, withFaults } from './steps.ts';
import { doTake, lateSaves, stateOfTake, undoing } from '../src/engine/take.ts';
import { all, copy, folder, halfway, MINE, problemOf, room, take, template } from './take-project.ts';

// Accept that breaks off, at a few steps of it that differ in kind, and with PUFFIN_EVERY_STEP=1 at every one. The other files that begin with take- do the same for what goes on around it.

test('when it breaks off at any step, doing it again finishes it and turning it round undoes it', { timeout: 1_800_000 }, async () => {
  const whole = join(room, 'whole');
  copy(template, whole);
  const names = await stepsOf(() => doTake(take({ repository: whole })));
  const chosen = someSteps(names);
  const [before, after] = [all(template), all(whole)];
  expect(names.length).toBeGreaterThan(30);
  let begun = 0;
  const seen = new Set<string>();
  await forEach(chosen.length, async (number) => {
    const at = chosen[number - 1]!;
    const [on, back] = [join(room, `on-${at}`), join(room, `back-${at}`)];
    copy(template, on);
    // The last steps only clean up, and a fault in them is no fault of the whole.
    await withFaults({ at }, () => doTake(take({ repository: on })).catch(() => {}));
    const state = halfway(on, template);
    if (seen.has(state)) return rmSync(on, { recursive: true });
    seen.add(state);
    // The same again, because a copy of it would have other files under the same names.
    copy(template, back);
    await withFaults({ at }, () => doTake(take({ repository: back })).catch(() => {}));
    for (const name of MINE) expect(readFileSync(join(on, name), 'utf8'), `${name} at step ${at}`).toBe(readFileSync(join(template, name), 'utf8'));
    if ((await stateOfTake(take({ repository: on }))) !== 'before') begun++;
    await doTake(take({ repository: on }));
    expect(all(on), `step ${at}, on`).toEqual(after);
    await doTake(undoing(take({ repository: back })));
    expect(all(back), `step ${at}, back`).toEqual(before);
    for (const one of [on, back]) rmSync(one, { recursive: true });
  });
  expect([seen.size > 2, begun > 0], `${seen.size} states, ${begun} begun`).toEqual([true, true]);
});

test('what a program still writes after Accept is kept, and said', async () => {
  const file = openSync(join(folder, 'changed.txt'), 'a'); // It opened the file before.
  await doTake(take());
  writeSync(file, 'the last line\n');
  closeSync(file);
  const [saved, ...others] = await lateSaves(folder, 'main');
  expect([others, saved!.path, readFileSync(saved!.place, 'utf8')]).toEqual([[], 'changed.txt', 'changed.txt\nthe last line\n']);
  expect(existsSync(join(folder, '.git/puffin-accept'))).toBe(false);
  expect(await lateSaves(folder, 'main')).toEqual([]);
});

test('a locked file and a full disk are named, and nothing changes', { timeout: 1_800_000 }, async () => {
  const before = all();
  execFileSync('chflags', ['uchg', join(folder, 'changed.txt')]);
  const locked = await problemOf(doTake(take()));
  execFileSync('chflags', ['nouchg', join(folder, 'changed.txt')]);
  expect(locked?.message).toMatch(/^Puffin cannot replace changed\.txt in .*locked or read-only\. Nothing was changed\.$/);
  expect(all()).toEqual(before);
  let count = 0;
  // One fault while it still prepares only makes it prepare again.
  await forEach(14, async (number) => {
    const at = number * 7 - 5;
    const place = join(room, `full-${at}`);
    copy(template, place);
    const { result } = await withFaults({ at, isCrash: false }, () => problemOf(doTake(take({ repository: place }))));
    if (!result) return;
    count++;
    expect(result.message, `step ${at}`).toMatch(/^(The disk is full|“git [a-z-]+” failed)\. Nothing was changed\.$/);
    expect(all(place)).toEqual(before);
  });
  expect(count).toBeGreaterThan(3);
});
