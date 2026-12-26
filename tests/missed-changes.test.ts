import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Host } from '../src/plugin-api/index.ts';
import { filesPlugin } from '../src/plugins/files/engine.ts';
import { gitPlugin } from '../src/plugins/git/engine.ts';
import { looking } from '../src/plugins/looking.ts';
import { terminalPlugin } from '../src/plugins/terminal/engine.ts';
import type { Place } from '../src/protocol/index.ts';
import { eventually, firstOf, online, openTrusted, stop, type TestClient } from './engine-client.ts';
import { begin, git, gitIn, home, project, startReal, write } from './worktree-client.ts';

// What is on the screen follows the disk, also when the system does not say what changes there, or only some of it.

const how = vi.hoisted(() => ({ told: 'none', count: 0 }));
vi.mock('node:fs', async (original) => {
  const real = await original<typeof import('node:fs')>();
  const watch = (folder: string, options: object, tell: (what: string, path: string | null) => void) =>
    real.watch(folder, options, (what, path) => {
      if (how.told === 'two of three' && ++how.count % 3) tell(what, path);
      if (how.told === 'late and twice') for (const wait of [300, 900]) setTimeout(tell, wait, what, path);
    });
  return { ...real, watch, default: { ...real, watch } };
});

/** What reading a file gave comes this much later, once. */
const reading = vi.hoisted(() => ({ late: 0 }));
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>();
  const readFile = async (path: string) => {
    const bytes = await real.readFile(path);
    if (String(path).endsWith('a.txt') && reading.late) await new Promise((go) => setTimeout(go, reading.late + (reading.late = 0)));
    return bytes;
  };
  return { ...real, readFile, default: { ...real, readFile } };
});

const [f, g, t] = [filesPlugin, gitPlugin, terminalPlugin];
let client: TestClient;
let id: string;
let own: Place;

beforeEach(async () => {
  how.told = 'none';
  stop();
  const remote = join(home, 'remote.git');
  gitIn(home, 'init', '-q', '--bare', remote);
  git('remote', 'add', 'origin', remote);
  git('push', '-qu', 'origin', 'main');
  await startReal([f, g, t]);
  client = await online();
  id = firstOf(client, await openTrusted(client, project)).id;
  own = { kind: 'own', repositoryId: id };
});
afterEach(() => vi.useRealTimers());

async function shown() {
  const [state, top, file] = [await client.watch(g, 'state', { repositoryId: id }), await client.watch(f, 'folder', { place: own, path: '' }), await client.watch(f, 'file', { place: own, path: 'a.txt' })];
  await eventually(() => expect(state.length).toBeGreaterThan(0));
  return {
    state, top, file,
    files: () => state.at(-1)!.files.map(({ path, change, staged }) => `${path} ${change} ${staged}`),
    marks: () => Object.fromEntries(top.at(-1)!.entries.map(({ name, change }) => [name, change])),
  };
}

for (const told of ['none', 'two of three'] as const) {
  test(`all of it is seen when the system tells ${told}`, async () => {
    how.told = told;
    const { state, file, files, marks } = await shown();
    write('a.txt', 'other\n');
    await eventually(() => expect([file.at(-1)?.text, files(), marks()['a.txt']]).toEqual(['other\n', ['a.txt changed no'], 'changed']), 10_000);
    write('new/deep/x.txt', 'x');
    await eventually(() => expect([files(), marks().new]).toEqual([['a.txt changed no', 'new/deep/x.txt added no'], 'added']), 10_000);
    write('new/deep/y.txt', 'y');
    git('add', 'a.txt');
    await eventually(() => expect([files()]).toEqual([['a.txt changed yes', 'new/deep/x.txt added no', 'new/deep/y.txt added no']]), 10_000);
    git('add', '.');
    git('commit', '-qm', 'all');
    await eventually(() => expect([files(), state.at(-1)!.upstream?.ahead, marks()['a.txt']]).toEqual([[], 1, null]), 10_000);
    git('push', '-q');
    await eventually(() => expect(state.at(-1)!.upstream?.ahead).toBe(0), 10_000);
    git('switch', '-qc', 'feature/one');
    await eventually(() => expect(state.at(-1)!.branch).toBe('feature/one'), 10_000);
    rmSync(join(project, 'a.txt'));
    await eventually(() => expect([file.at(-1), files(), marks()['a.txt']]).toEqual([null, ['a.txt deleted no'], undefined]), 10_000);
  });
}

test('what the user does in Puffin or a terminal, and coming back to the window, is seen at once', async () => {
  const { file, files } = await shown();
  // Its own looks come after two seconds, so with these it is not those.
  const soon = 1500;
  await new Promise((go) => setTimeout(go, 500));
  write('a.txt', 'by another program\n');
  await client.ask('setInView', { isInView: true });
  await eventually(() => expect(file.at(-1)?.text).toBe('by another program\n'), soon);
  await eventually(() => expect(files()).toHaveLength(1), 10_000);
  await client.call(g, 'stage', { repositoryId: id, paths: ['a.txt'], isStaged: true });
  await eventually(() => expect(files()).toEqual(['a.txt changed yes']), 10_000);
  const { id: terminalId } = await client.call(t, 'open', { place: own, columns: 80, rows: 24 });
  await client.call(t, 'write', { terminalId, text: 'echo typed > a.txt\r' });
  await eventually(() => expect(file.at(-1)?.text).toBe('typed\n'), 10_000);
  await client.call(t, 'close', { terminalId });
});

test('a hidden window follows nothing by itself, and has all of it when it is back', async () => {
  const { file } = await shown();
  await client.ask('setInView', { isInView: false });
  await new Promise((go) => setTimeout(go, 1000));
  write('a.txt', 'meanwhile\n');
  await new Promise((go) => setTimeout(go, 4000));
  expect(file).toHaveLength(1);
  await client.ask('setInView', { isInView: true });
  await eventually(() => expect(file.at(-1)?.text).toBe('meanwhile\n'), 10_000);
});

test('a window that is hidden when it connects is hidden for what it follows after that', async () => {
  const other = await online();
  await other.ask('setInView', { isInView: false });
  await other.ask('setInView', { isInView: false });
  const file = await other.watch(f, 'file', { place: own, path: 'a.txt' });
  await new Promise((go) => setTimeout(go, 1000));
  write('a.txt', 'meanwhile\n');
  await new Promise((go) => setTimeout(go, 4000));
  expect(file).toHaveLength(1);
  await other.ask('setInView', { isInView: true });
  await eventually(() => expect(file.at(-1)?.text).toBe('meanwhile\n'), 10_000);
});

test('what was read first never comes after what was read later', async () => {
  reading.late = 4000; // Its own look comes after two seconds.
  const following = client.watch(f, 'file', { place: own, path: 'a.txt' });
  await new Promise((go) => setTimeout(go, 1000));
  write('a.txt', 'newer\n');
  const file = await following;
  await eventually(() => expect(file.at(-1)?.text).toBe('newer\n'), 10_000);
  expect(file.map((one) => one?.text).lastIndexOf('newer\n')).toBe(file.length - 1);
  expect(file).toHaveLength(2);
});

test('what an agent changes in its copy is followed there', async () => {
  const begun = await begin('echo one > made.txt');
  const place: Place = { kind: 'copy', repositoryId: firstOf(begun.client).id, chatId: begun.chatId };
  const file = await begun.client.watch(f, 'file', { place, path: 'made.txt' });
  expect(file.at(-1)?.text).toBe('one\n');
  await begun.client.ask('sendMessage', { chatId: begun.chatId, text: 'echo two > made.txt' });
  await eventually(() => expect(file.at(-1)?.text).toBe('two\n'), 10_000);
});

test('a change that is told late or twice changes nothing: nothing is sent again, and nothing older', async () => {
  how.told = 'late and twice';
  const { state, file, files } = await shown();
  for (const text of ['one\n', 'two\n', 'three\n']) {
    await client.call(f, 'write', { place: own, path: 'a.txt', text, version: file.at(-1)!.version });
    await eventually(() => expect(file.at(-1)?.text).toBe(text), 10_000);
  }
  await eventually(() => expect(files()).toEqual(['a.txt changed no']), 10_000);
  await new Promise((go) => setTimeout(go, 3000));
  expect(file.slice(1).map((one) => one?.text)).toEqual(['one\n', 'two\n', 'three\n']);
  for (const values of [state, file] as unknown[][]) values.slice(1).forEach((value, at) => expect(JSON.stringify(value)).not.toBe(JSON.stringify(values[at])));
});

test('what changes something reads the disk itself, whatever is on the screen', async () => {
  const { file } = await shown();
  const { version } = file.at(-1)!;
  write('a.txt', 'by another program\n');
  // Nothing on the screen can know it yet.
  await expect(client.call(f, 'write', { place: own, path: 'a.txt', text: 'mine\n', version })).rejects.toThrow('changed on the disk');
  await client.call(g, 'stage', { repositoryId: id, paths: ['a.txt'], isStaged: true });
  expect(git('show', ':a.txt')).toContain('by another program');
  write('b.txt', 'only on the disk\n');
  const { undo } = await client.call(g, 'discard', { repositoryId: id, paths: ['b.txt'] });
  expect(git('status', '--porcelain')).not.toContain('b.txt');
  await client.call(g, 'bringBack', { repositoryId: id, undo });
  expect(git('diff', '--', 'b.txt')).toContain('only on the disk');
  await client.call(g, 'commit', { repositoryId: id, message: 'one' });
  const plan = (await client.call(g, 'planPush', { repositoryId: id }))!;
  git('commit', '-q', '--allow-empty', '-m', 'in a terminal');
  await expect(client.call(g, 'push', { repositoryId: id, planId: plan.planId })).rejects.toThrow('Nothing was pushed');
  git('switch', '-qc', 'here');
  await client.call(g, 'switchTo', { repositoryId: id, branch: 'main', isNew: false });
  expect(git('branch', '--show-current').trim()).toBe('main');
});

test('it looks in proportion to what a look takes, and not at all when nobody follows', async () => {
  vi.useFakeTimers();
  const acts = new Set<() => void>();
  let isInView = true;
  const host = { isInView: () => isInView, onActed: (tell: () => void) => (acts.add(tell), () => void acts.delete(tell)) } as unknown as Host;
  const takes = (time: number) => new Promise<void>((go) => setTimeout(go, time));
  let looks = 0;
  let glances = 0;
  const all = looking(host, () => (looks++, takes(1000)), () => {}, async () => (glances++, await takes(100), false));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(looks).toBe(1); // Only to be sure.
  expect(glances).toBeGreaterThan(20);
  expect(glances).toBeLessThan(30);
  // One after another, without a pause between them it would be 60.
  const busy = setInterval(all.again, 10);
  looks = 0;
  await vi.advanceTimersByTimeAsync(60_000);
  clearInterval(busy);
  expect(looks).toBeGreaterThan(25);
  expect(looks).toBeLessThanOrEqual(31);
  // Hidden: nothing by itself, but what is known to be different, and all when the window is back.
  isInView = false;
  await vi.advanceTimersByTimeAsync(5000);
  [looks, glances] = [0, 0];
  await vi.advanceTimersByTimeAsync(600_000);
  expect([looks, glances]).toEqual([0, 0]);
  all.again();
  await vi.advanceTimersByTimeAsync(2000);
  expect([looks, glances]).toEqual([1, 0]);
  isInView = true;
  for (const tell of acts) tell();
  await vi.advanceTimersByTimeAsync(500);
  expect(glances).toBeGreaterThan(0);
  all.end();
  await vi.advanceTimersByTimeAsync(5000);
  [looks, glances] = [0, 0];
  await vi.advanceTimersByTimeAsync(600_000);
  expect([looks, glances, acts.size]).toEqual([0, 0, 0]);
});

test('an open folder is followed too', async () => {
  mkdirSync(join(project, 'many'));
  writeFileSync(join(project, 'many/one.txt'), '1');
  const folder = await client.watch(f, 'folder', { place: own, path: 'many' });
  writeFileSync(join(project, 'many/two.txt'), '2');
  await eventually(() => expect(folder.at(-1)!.entries.map(({ name }) => name)).toEqual(['one.txt', 'two.txt']), 10_000);
});
