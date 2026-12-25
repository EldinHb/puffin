import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Host } from '../src/plugin-api/index.ts';
import { Glance } from '../src/plugins/glance.ts';

// What `glance.ts` sees, and what it costs. git is real, and each look at a file is counted.

const disk = vi.hoisted(() => ({ looks: 0, slow: 0, behind: 0, isWhole: false }));
vi.mock('node:fs', async (original) => {
  const real = await original<typeof import('node:fs')>();
  const lstatSync = (path: string, options: object) => {
    disk.looks++;
    for (const until = performance.now() + disk.slow; performance.now() < until;);
    const about = real.lstatSync(path, options);
    const time = (one: number) => (disk.isWhole ? Math.floor(one / 1000) * 1000 : one) - disk.behind;
    return about && Object.assign(about, { mtimeMs: time(about.mtimeMs), ctimeMs: time(about.ctimeMs) });
  };
  const statfsSync = (path: string) => ({ ...real.statfsSync(path), type: disk.behind && path === folder ? 7 : 26 });
  return { ...real, lstatSync, statfsSync, default: { ...real, lstatSync, statfsSync } };
});

const FILES = 400;
let folder: string;
let glances: Glance[];
const git = (...args: string[]) => execFileSync('git', ['-C', folder, '-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
const host = { git: (_: string, args: string[]) => Promise.resolve(git(...args)) } as Pick<Host, 'git'>;
const write = (path: string, text: string) => writeFileSync(join(folder, path), text);
const glance = () => {
  const one = new Glance(host, folder);
  glances.push(one);
  return one;
};
/** As a view does it. */
async function look(one: Glance, meanwhile = () => {}) {
  await one.begin();
  const changed = git('--no-optional-locks', 'status', '--porcelain', '-uall', '--no-renames').split('\n').filter(Boolean).map((line) => line.slice(3));
  meanwhile();
  await one.end(changed);
}
/** Late enough for a look at all files. */
const later = () => new Promise((go) => setTimeout(go, 400));
const sees = async (one: Glance) => (await later(), one.sees(true));

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'puffin-glance-'));
  glances = [];
  git('init', '-q');
  for (let at = 0; at < FILES; at++) {
    if (at < 20) mkdirSync(join(folder, `d${at}`));
    write(`d${at % 20}/f${at}.txt`, `${at}\n`);
  }
  git('add', '.');
  git('commit', '-qm', 'one');
  Object.assign(disk, { slow: 0, behind: 0, isWhole: false });
});
afterEach(() => {
  for (const one of glances) one.close();
  rmSync(folder, { recursive: true });
});

test('while files keep changing, all files are not looked at again for each look of git, and once for all views', async () => {
  const [first, second] = [glance(), glance()];
  await Promise.all([look(first), look(second)]);
  disk.looks = 0;
  for (let round = 0; round < 20; round++) {
    write(`d1/new${round}.txt`, 'x');
    await Promise.all([look(first), look(second)]);
  }
  expect(disk.looks).toBeLessThan(20 * 2 * 120); // It was three times all files, for each of them.
  await later();
  disk.looks = 0;
  await Promise.all([first.sees(true), second.sees(true)]);
  expect(disk.looks).toBeLessThan(FILES * 1.5);
});

test('it sees every change once, also one while git was looking', async () => {
  const one = glance();
  await look(one);
  expect(await sees(one)).toBe(false);
  const changes: (() => void)[] = [
    () => write('d2/f2.txt', 'other\n'),
    () => write('d2/f2.txt', 'and again\n'),
    () => write('d3/new.txt', 'new\n'),
    () => write('d3/new.txt', 'newer\n'),
    () => rmSync(join(folder, 'd4/f4.txt')),
    () => rmSync(join(folder, 'd5'), { recursive: true }),
    () => void git('add', '-A'),
    () => void git('commit', '-qm', 'two'),
    () => void git('switch', '-qc', 'other'),
  ];
  for (const [at, change] of changes.entries()) {
    change();
    expect(await sees(one), `change ${at}`).toBe(true);
    await look(one);
    expect(await sees(one), `after ${at}`).toBe(false);
  }
  for (const meanwhile of [() => write('d6/f6.txt', 'meanwhile\n'), () => write('d6/f6.txt', 'and again\n'), () => write('d6/also.txt', 'x'), () => void git('add', '-A')]) {
    await look(one, meanwhile);
    expect(await sees(one)).toBe(true);
    await look(one);
    expect(await sees(one)).toBe(false);
  }
});

for (const [what, clock] of [['is behind', { behind: 60_000 }], ['has whole seconds', { isWhole: true }]] as const)
  test(`it sees a change while git was looking also when the clock of the disk ${what}, and is calm after it`, async () => {
    Object.assign(disk, clock);
    const one = glance();
    await look(one);
    const calm = () => vi.waitFor(async () => (await look(one), expect(await sees(one)).toBe(false)), 10_000);
    await calm();
    write('d6/f6.txt', '1\n');
    await look(one, () => write('d6/f6.txt', '2\n')); // The same size, and in the same second.
    expect(await sees(one)).toBe(true);
    await calm();
  });

test('what one view already knows is still news to the other', async () => {
  const [first, second] = [glance(), glance()];
  await Promise.all([look(first), look(second)]);
  write('d7/f7.txt', 'other\n');
  await later(); // Not in the same millisecond as git's look: then it looks once more to be sure.
  await look(first);
  expect(await sees(first)).toBe(false);
  expect(await second.sees(true)).toBe(true);
});

test('on a slow disk others get a turn all the time, and nothing goes on for a view that is closed', async () => {
  const one = glance();
  await look(one);
  await later();
  disk.slow = 2;
  // In looks and not in time, because this computer can be busy.
  let [most, last, isOver] = [0, disk.looks, false];
  const turn = () => {
    most = Math.max(most, disk.looks - last);
    last = disk.looks;
    if (!isOver) setImmediate(turn);
  };
  turn();
  const seeing = one.sees(true);
  await new Promise((go) => setTimeout(go, 300));
  one.close();
  await seeing;
  isOver = true;
  expect(most).toBeGreaterThan(0);
  expect(most).toBeLessThan(10); // Of 400.
  const { looks } = disk;
  await new Promise((go) => setTimeout(go, 50));
  expect(disk.looks).toBe(looks);
});
