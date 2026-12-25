import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { forEach, withFaults } from './steps.ts';
import { doTake, stateOfTake, type Saved } from '../src/engine/take.ts';
import { all, commits, copy, gitIn, room, take, template } from './take-project.ts';

// The disk says no at any step: once, or from that moment on every time to this kind of work. Whatever fails, two
// things hold. When Accept says that it is done, it is, and no later Accept takes it back. When it says
// no, everything is as it was, or the user hears where their file is and the next try brings it in order.

const seen = (place: string) => {
  const now = all(place);
  return { ...now, files: Object.fromEntries(Object.entries(now.files).filter(([name]) => !name.endsWith('/'))), left: [] };
};
/** An Accept of something else, on top of what the branch is at. */
function another(place: string) {
  const git = gitIn(place);
  const from = git('rev-parse', 'refs/heads/main');
  return { from, to: git('commit-tree', `${from}^{tree}`, '-p', from, '-m', 'other') };
}

const CODES = ['ENOSPC', 'ENOTSUP', 'EACCES'];

/** Each step says no for one of these reasons, and with PUFFIN_ALL=1 for all of them. In a file of its own for each, so that they go side by side. */
export function refuseEverywhere(isAlways: boolean) {
  for (const [index, code] of CODES.entries()) {
    test(`${code} at any step, ${isAlways ? 'and from then on for that kind of step' : 'once'}`, { timeout: 1_800_000 }, async () => {
      const whole = join(room, `whole-${code}-${isAlways}`);
      copy(template, whole);
      const { count } = (await withFaults({}, () => doTake(take({ repository: whole })))).faults;
      const [before, after] = [seen(template), seen(whole)];
      const ends = new Set<string>();
      await forEach(count, async (at) => {
        if (!process.env.PUFFIN_ALL && at % CODES.length !== index) return;
        const place = join(room, `no-${code}-${isAlways}-${at}`);
        const where = `step ${at}`;
        copy(template, place);
        const mine = take({ repository: place });
        const saved: Saved[] = [];
        const { result } = await withFaults({ at, code, isAlways, isCrash: false }, () => doTake(mine, saved).then(() => null, (error: unknown) => error as Error));
        const isTorn = result?.message.includes('half done') ?? false;
        ends.add(result === null ? 'done' : isTorn ? 'torn' : 'refused');
        if (isTorn) {
          // Each file of the user that is away is named.
          for (const name of ['changed.txt', 'deep/in/deleted.txt', 'becomes-folder', 'becomes-link.txt']) {
            if (existsSync(join(place, name))) continue;
            const named = saved.find(({ path }) => path === name);
            if (gitIn(place)('rev-parse', 'main') === commits.from) expect(named && readFileSync(named.place, 'utf8'), `${name}, ${where}`).toBe(`${name}\n`);
          }
          await doTake(mine);
          expect(seen(place), where).toEqual(after);
        } else {
          expect(seen(place), where).toEqual(result === null ? after : before);
          expect(await stateOfTake(mine), where).toBe(result === null ? 'done' : 'before');
        }
        // Something else comes, and what is there stays.
        const files = seen(place).files;
        await doTake(take({ repository: place, ...another(place) }));
        expect(seen(place).files, `${where}, after another one`).toEqual(files);
        expect(all(place).left, where).toEqual([]);
        rmSync(place, { recursive: true });
      });
      expect(ends).toContain('refused');
      expect(ends).toContain('done');
    });
  }
}
