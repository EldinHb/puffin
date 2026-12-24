import { execFileSync } from 'node:child_process';
import { closeSync, existsSync, openSync, readFileSync, renameSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { forEach, withFaults } from './steps.ts';
import { doTake, lateSaves, stateOfTake, TornError, undoing, type Saved } from '../src/engine/take.ts';
import { all, commits, copy, filesOf, folder, MINE, problemOf, room, take, template, write } from './take-project.ts';

// Accept that breaks off, at every step of it.

test('when it breaks off at any step, doing it again finishes it and turning it round undoes it', { timeout: 240_000 }, async () => {
  const whole = join(room, 'whole');
  copy(template, whole);
  const { count } = (await withFaults({}, () => doTake(take({ repository: whole })))).faults;
  const [before, after] = [all(template), all(whole)];
  expect(count).toBeGreaterThan(30);
  let begun = 0;
  const seen = new Set<string>();
  await forEach(count, async (at) => {
    const [on, back] = [join(room, `on-${at}`), join(room, `back-${at}`)];
    copy(template, on);
    // The last steps only clean up, and a fault in them is no fault of the whole.
    await withFaults({ at }, () => doTake(take({ repository: on })).catch(() => {}));
    // Breaking off before and after something that writes nothing is the same.
    const own = join(on, '.git');
    const isOldIndex = readFileSync(join(own, 'index')).equals(readFileSync(join(template, '.git/index')));
    const state = JSON.stringify([filesOf(on), Object.keys(filesOf(own)).filter((name) => /puffin|lock/.test(name)), readFileSync(join(own, 'refs/heads/main'), 'utf8'), isOldIndex]);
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
  expect([seen.size, begun].every((one) => one > 10), `${seen.size} states, ${begun} begun`).toBe(true);
});

test('when one step fails, everything is as it was, or all of it is there', { timeout: 240_000 }, async () => {
  // Git does not know empty folders, and one that stays does no harm.
  const seen = (place: string) => {
    const now = all(place);
    return { ...now, files: Object.fromEntries(Object.entries(now.files).filter(([name]) => !name.endsWith('/'))) };
  };
  const whole = join(room, 'whole-too');
  copy(template, whole);
  const { count } = (await withFaults({}, () => doTake(take({ repository: whole })))).faults;
  const [before, after] = [seen(template), seen(whole)];
  await forEach(count, async (at) => {
    const place = join(room, `once-${at}`);
    copy(template, place);
    const mine = take({ repository: place });
    const { result } = await withFaults({ at, isCrash: false }, () => doTake(mine).then(() => null, (error: unknown) => error));
    expect(result, `step ${at}`).not.toBeInstanceOf(TornError);
    // A lock or a folder that could not be removed goes with the next try.
    if (seen(place).left.length) await doTake(result ? undoing(mine) : mine);
    expect(seen(place), `step ${at}`).toEqual(result ? before : after);
    rmSync(place, { recursive: true });
  });
});

// What a program of the user does just before a step of Accept, at every one of them.
const EDITS: Record<string, (at: string) => string | null> = {
  'writes in a file': (at) => (writeFileSync(join(at, 'changed.txt'), 'saved just now\n'), 'saved just now\n'),
  'puts another file in its place, as most editors do': (at) => {
    writeFileSync(join(at, '.changed.swp'), 'saved just now\n');
    renameSync(join(at, '.changed.swp'), join(at, 'changed.txt'));
    return 'saved just now\n';
  },
};
for (const [what, edit] of Object.entries(EDITS)) {
  test(`when the user ${what} at any step, that is kept`, { timeout: 240_000 }, async () => {
    const whole = join(room, `whole-${what.length}`);
    copy(template, whole);
    const { count } = (await withFaults({}, () => doTake(take({ repository: whole })))).faults;
    const ends = new Set<string>();
    await forEach(count, async (at) => {
      const place = join(room, `edit-${at}`);
      copy(template, place);
      let step = 0;
      const saved: Saved[] = [];
      const onStep = () => void (++step === at && edit(place));
      const { result } = await withFaults({ onStep }, () => problemOf(doTake(take({ repository: place }), saved)));
      expect(result, `step ${at}`).not.toBeInstanceOf(TornError);
      saved.push(...(await lateSaves(place, 'main')));
      const versions = [join(place, 'changed.txt'), ...saved.map((one) => one.place)].map((path) => readFileSync(path, 'utf8'));
      expect(versions, `step ${at}: ${result?.message}`).toContain('saved just now\n');
      expect(existsSync(join(place, '.git/index.lock'))).toBe(false);
      for (const name of MINE) expect(readFileSync(join(place, name), 'utf8'), `${name} at step ${at}`).toBe(readFileSync(join(template, name), 'utf8'));
      const branch = readFileSync(join(place, '.git/refs/heads/main'), 'utf8').trim();
      expect(branch, `step ${at}`).toBe(result ? commits.from : commits.to);
      ends.add(result ? 'refused' : 'done');
      rmSync(place, { recursive: true });
    });
    expect(ends).toEqual(new Set(['refused', 'done']));
  });
}

test('a new file of the user in the place of a new one of the agent stays, at any step', { timeout: 240_000 }, async () => {
  const name = 'new/ünïcode and\n.txt';
  const whole = join(room, 'whole-new');
  copy(template, whole);
  const { count } = (await withFaults({}, () => doTake(take({ repository: whole })))).faults;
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

test('what a program still writes after Accept is kept, and said', async () => {
  const file = openSync(join(folder, 'changed.txt'), 'a'); // It opened the file before.
  await doTake(take());
  writeSync(file, 'the last line\n');
  closeSync(file);
  const [saved, ...others] = await lateSaves(folder, 'main');
  expect([others, saved!.path, readFileSync(saved!.place, 'utf8')]).toEqual([[], 'changed.txt', 'changed.txt\nthe last line\n']);
  expect(existsSync(join(folder, '.git/puffin-accept-done'))).toBe(false);
  expect(await lateSaves(folder, 'main')).toEqual([]);
});

test('a locked file and a full disk are named, and nothing changes', async () => {
  const before = all();
  execFileSync('chflags', ['uchg', join(folder, 'changed.txt')]);
  const locked = await problemOf(doTake(take()));
  execFileSync('chflags', ['nouchg', join(folder, 'changed.txt')]);
  expect(locked?.message).toMatch(/^Puffin cannot replace changed\.txt in .*locked or read-only\. Nothing was changed\.$/);
  expect(all()).toEqual(before);
  let count = 0;
  for (let at = 2; at < 40; at += 6) {
    const place = join(room, `full-${at}`);
    copy(template, place);
    const { result } = await withFaults({ at, isCrash: false }, () => problemOf(doTake(take({ repository: place }))));
    if (!result) continue;
    count++;
    expect(result.message, `step ${at}`).toMatch(/^(The disk is full|“git [a-z-]+” failed)\. Nothing was changed\.$/);
    expect(all(place)).toEqual(before);
  }
  expect(count).toBeGreaterThan(3);
});
