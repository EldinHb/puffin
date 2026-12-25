import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from 'vitest';
import { forEach, withFaults } from './steps.ts';
import { doTake, lateSaves, TornError, type Saved } from '../src/engine/take.ts';
import { commits, copy, MINE, problemOf, room, take, template } from './take-project.ts';

/** What a program of the user does just before or after a step of Accept, at every one of them. */
export async function editAtEveryStep(edit: (at: string) => void) {
  const whole = join(room, 'whole');
  copy(template, whole);
  let count = 0;
  await withFaults({ onStep: () => void count++ }, () => doTake(take({ repository: whole })));
  const ends = new Set<string>();
  await forEach(count, async (at) => {
    const place = join(room, `edit-${at}`);
    copy(template, place);
    let step = 0;
    const saved: Saved[] = [];
    const onStep = () => void (++step === at && edit(place));
    const { result } = await withFaults({ onStep }, () => problemOf(doTake(take({ repository: place }), saved)));
    expect(step, 'the steps are the same each time, so the edit was made').toBeGreaterThanOrEqual(at);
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
}
