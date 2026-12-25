import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { forEach, withFaults } from './steps.ts';
import { withOwnSettings } from '../src/engine/git.ts';
import { doTake, TornError, undoing } from '../src/engine/take.ts';
import { all, copy, room, take, template } from './take-project.ts';

test('when one step fails, everything is as it was, or all of it is there', { timeout: 1_800_000 }, async () => {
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

test('git’s passing folder goes after the last copy into it, so a full disk is what the user hears', async () => {
  const said = new Set<string>();
  const work = () => withOwnSettings(template, { filters: false }, () => Promise.resolve('done'));
  const { count } = (await withFaults({}, work)).faults;
  await forEach(400, async (number) => {
    const { result } = await withFaults({ at: 1 + (number % count), isCrash: false }, () => work().catch((error: Error) => error.message));
    said.add(result);
  });
  expect(said).toEqual(new Set(['no room']));
});
