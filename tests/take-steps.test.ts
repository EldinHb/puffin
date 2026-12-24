import type * as childProcess from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type * as fsPromises from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { doTake, hasBegun, TornError, undoing } from '../src/engine/take.ts';
import { all, commits, copy, filesOf, folder, git, MINE, problemOf, room, take, template } from './take-project.ts';

// Accept that breaks off, at every step of it.

/** Counts what writes something, and breaks off there: for good, as a crash does, or only that once. */
interface Faults {
  count: number;
  at: number;
  isCrash: boolean;
  isDown: boolean;
  onStep?: (name: string) => void;
}
/** Of each run its own, so that they can go side by side. */
const run = await vi.hoisted(async () => new (await import('node:async_hooks')).AsyncLocalStorage<Faults>());
function step(name: string) {
  const faults = run.getStore();
  if (!faults) return;
  faults.onStep?.(name);
  if (faults.isDown) throw new Error('crashed');
  if (++faults.count !== faults.at) return;
  faults.isDown = faults.isCrash;
  throw Object.assign(new Error('no room'), { code: 'ENOSPC' });
}
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof fsPromises>();
  const writing = ['chmod', 'copyFile', 'link', 'mkdir', 'open', 'rename', 'rm', 'rmdir', 'symlink', 'unlink'] as const;
  const counted = writing.map((name) => [
    name,
    (...args: unknown[]) => {
      if (!String(args[0]).includes('/puffin-index-')) {
        try {
          step(name);
        } catch (error) {
          return Promise.reject(error as Error);
        }
      }
      return (real[name] as (...given: unknown[]) => Promise<unknown>)(...args);
    },
  ]);
  return { ...real, ...(Object.fromEntries(counted) as object) };
});
vi.mock('node:child_process', async (original) => {
  const real = await original<typeof childProcess>();
  const execFile = (program: string, args: string[], options: object, done: (error: Error | null, stdout: string, stderr: string) => void) => {
    if (['update-ref', 'update-index', 'checkout-index'].includes(args[0]!)) {
      try {
        step(`git ${args[0]}`);
      } catch (error) {
        setImmediate(() => done(error as Error, '', ''));
        return { stdin: { on: () => {}, end: () => {} } };
      }
    } else if (run.getStore()?.isDown) {
      setImmediate(() => done(new Error('crashed'), '', ''));
      return { stdin: { on: () => {}, end: () => {} } };
    }
    return real.execFile(program, args, options, done as never);
  };
  return { ...real, execFile };
});

const withFaults = <T>(given: Partial<Faults>, work: () => Promise<T>) => {
  const faults = { count: 0, at: Infinity, isCrash: true, isDown: false, ...given };
  return run.run(faults, async () => ({ faults, result: await work() }));
};

/** Does this for each number, a few at a time. */
async function forEach(count: number, work: (number: number) => Promise<void>) {
  let next = 1;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (next <= count) await work(next++);
  }));
}

test('when it breaks off at any step, doing it again finishes it and turning it round undoes it', { timeout: 120_000 }, async () => {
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
    copy(on, back);
    for (const name of MINE) expect(readFileSync(join(on, name), 'utf8'), `${name} at step ${at}`).toBe(readFileSync(join(template, name), 'utf8'));
    if (await hasBegun(take({ repository: on }))) begun++;
    await doTake(take({ repository: on }));
    expect(all(on), `step ${at}, on`).toEqual(after);
    await doTake(undoing(take({ repository: back })));
    expect(all(back), `step ${at}, back`).toEqual(before);
    for (const one of [on, back]) rmSync(one, { recursive: true });
  });
  expect([seen.size, begun].every((one) => one > 10), `${seen.size} states, ${begun} begun`).toBe(true);
});

test('when one step fails, everything is as it was, or all of it is there', { timeout: 120_000 }, async () => {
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

test('a file that is written just when Accept replaces it keeps what was written', async () => {
  const before = all();
  let isWritten = false;
  // An editor saves right after the last look.
  const onStep = (name: string) => {
    if (name !== 'link' || !existsSync(join(folder, '.git/puffin-accept/new/changed.txt')) || isWritten) return;
    isWritten = true;
    writeFileSync(join(folder, 'changed.txt'), 'saved just now\n');
  };
  const { result } = await withFaults({ onStep }, () => problemOf(doTake(take())));
  expect(result?.message).toBe('You are changing changed.txt yourself. Nothing was changed.');
  expect(readFileSync(join(folder, 'changed.txt'), 'utf8')).toBe('saved just now\n');
  expect(git('rev-parse', 'main')).toBe(commits.from);
  expect({ ...all().files, 'changed.txt': '' }).toEqual({ ...before.files, 'changed.txt': '' });
});
