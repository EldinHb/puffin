import type * as fs from 'node:fs';
import { existsSync, linkSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { isDown, step, withFaults } from './steps.ts';
import { createHash } from 'node:crypto';
import type { Host } from '../src/plugin-api/index.ts';
import { filesPlugin } from '../src/plugins/files/engine.ts';
import { room } from './take-project.ts';

// A save that breaks off at any step, as with a crash or a full disk: the file is the old one or the new
// one, and never a part of it. After the next start that also holds for a file with more names.

vi.mock('node:fs', async (original) => {
  const real = await original<typeof fs>();
  const before = <A extends unknown[], R>(name: string, work: (...args: A) => R) => (...args: A): R => (step(name), work(...args));
  return {
    ...real,
    renameSync: before('renameSync', real.renameSync),
    ftruncateSync: before('ftruncateSync', real.ftruncateSync),
    fsyncSync: before('fsyncSync', real.fsyncSync),
    // Only a part gets there, also when it breaks off after it.
    writeSync: (file: number, bytes: Buffer, from: number, length: number, at: number) => {
      const part = Math.ceil(length / 3);
      step('writeSync');
      return real.writeSync(file, bytes, from, part, at);
    },
  };
});

function hostOf(folder: string, data: Map<string, unknown>) {
  return {
    folderOf: () => Promise.resolve({ folder, canWrite: true }),
    inTurn: (_: string, work: () => Promise<unknown>) => work(),
    fault: () => {},
    changed: () => {},
    store: {
      get: (key: string) => data.get(key),
      list: (prefix: string) => [...data].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => ({ key, value: structuredClone(value) })),
      write: (changes: Record<string, unknown>) => {
        step('store');
        for (const [key, value] of Object.entries(changes)) if (value === undefined) data.delete(key);
          else data.set(key, structuredClone(value));
      },
    },
  } as unknown as Host;
}

const OLD = 'the old text, line one\nand two\n';
const NEW = 'THE NEW TEXT IS LONGER THAN WHAT WAS THERE\nand has more lines\nthan that\n';

test.each([['longer', OLD, NEW], ['shorter', NEW, OLD]].flatMap(([how, old, next]) => ([[1, true], [2, true], [1, false], [2, false]] as const).map(([names, isCrash]) => [how, names, isCrash, old, next] as const)))('a save that is %s, of a file with %i name(s), that breaks off (crash: %s) leaves no half file', async (_, names, isCrash, old, next) => {
  const save = async (at: number, act: (path: string) => void = () => {}) => {
    const folder = join(room, `save-${names}-${isCrash}-${at}-${old!.length}`);
    mkdirSync(folder, { recursive: true });
    const path = join(folder, 'a.txt');
    writeFileSync(path, old!);
    if (names === 2) linkSync(path, join(folder, 'b.txt'));
    const data = new Map<string, unknown>();
    const version = createHash('sha256').update(old!).digest('hex');
    const { faults, result } = await withFaults({ at, isCrash }, async () => {
      const works = await Promise.resolve(filesPlugin.start(hostOf(folder, data)).calls.write({ place: { kind: 'own', repositoryId: 'r' }, path: 'a.txt', text: next!, version })).then(() => true, () => false);
      expect(isDown()).toBe(isCrash && at <= 1000 && !works ? true : isDown());
      return works;
    });
    if (isCrash) {
      act(path);
      filesPlugin.start(hostOf(folder, data));
    }
    const now = readFileSync(path, 'utf8');
    const seen = { now, too: names === 2 ? readFileSync(join(folder, 'b.txt'), 'utf8') : now, left: data.size, files: readdirSync(folder).filter((name) => !name.startsWith('.puffin-writes-')).length, count: faults.count, works: result };
    rmSync(folder, { recursive: true });
    return seen;
  };
  const { count, now } = await save(1_000_000);
  expect([now, count > (names === 2 ? 5 : 3)]).toEqual([next, true]);
  const outcomes = new Set<string>();
  for (let at = 1; at <= count; at++) {
    const seen = await save(at);
    expect([old, next], `step ${at}`).toContain(seen.now);
    expect([seen.too, seen.files], `step ${at}`).toEqual([seen.now, names]);
    // What did not work changed nothing; a fault in clearing up at the end may leave a note for the next start.
    if (!isCrash && !seen.works) expect(seen.now, `step ${at}`).toBe(old);
    if (isCrash) expect(seen.left, `step ${at}`).toBe(0);
    outcomes.add(seen.now);
    // What the user wrote before Puffin was there again stays.
    if (isCrash) expect((await save(at, (path) => writeFileSync(path, 'by the user meanwhile'))).now, `step ${at}`).toBe('by the user meanwhile');
  }
  expect(outcomes.size).toBe(isCrash ? 2 : outcomes.size);
  expect(existsSync(room)).toBe(true);
});
