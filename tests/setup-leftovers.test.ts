import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { expect, test, vi } from 'vitest';
import { runCommand } from '../src/engine/run-command.ts';
import { Store } from '../src/engine/store.ts';
import type { Worktree } from '../src/protocol/index.ts';
import { begin, copiesRoot, copy, filesIn, home, write } from './worktree-client.ts';

// What a command that Puffin runs itself leaves behind ends with it, however soon the command ends.

vi.setConfig({ testTimeout: 120_000 });
const LATE = "nohup sh -c 'sleep 3; echo late > late.txt' > /dev/null 2>&1 &";
const LOOSE = `perl -MPOSIX -e 'fork && exit; POSIX::setsid(); fork && exit; sleep 3; open F, ">late.txt"; print F "late"; close F' > /dev/null 2>&1`;

test.each([['in its own group', LATE], ['loose from everything', LOOSE]])('what the setup leaves running writes nothing in a chat: %s', async (_, setup) => {
  const begun = await begin('echo 1 > n.txt', { setup });
  await sleep(4000);
  expect(existsSync(join(copy(begun).folder, 'late.txt'))).toBe(false);
  await begun.say('echo 2 > m.txt');
  expect(filesIn(begun)?.sort()).toEqual(['added m.txt', 'added n.txt']);
});

function here() {
  const folder = join(copiesRoot, 'one');
  write('x.txt', 'x\n', folder);
  return { store: new Store(home), copy: { folder, top: folder } as Worktree, folder };
}

test.each([true, false])('it tells how a command ended, in a sandbox: %s', async (inSandbox) => {
  const { store, copy: place, folder } = here();
  const ran = (command: string, signal = new AbortController().signal) => runCommand(store, place, command, inSandbox, signal);
  expect(await ran('echo well; exit 0')).toMatchObject({ hasWorked: true, output: 'well\n' });
  expect(await ran('echo bad >&2; exit 3')).toMatchObject({ hasWorked: false, output: 'bad\n' });
  expect(await ran('kill -9 $$')).toMatchObject({ hasWorked: false });
  // As scripts do that end what they started.
  expect(await ran("trap '' TERM; sleep 50 & kill 0; echo well")).toMatchObject({ hasWorked: true });
  await ran(LATE);
  await sleep(4000);
  expect(existsSync(join(folder, 'late.txt'))).toBe(false);
  expect(store.processes()).toEqual([]);
  store.close();
});

test('Stop ends a command at once, with what it started', async () => {
  const { store, copy: place, folder } = here();
  const stop = new AbortController();
  const running = runCommand(store, place, '(sleep 3; echo late > late.txt) & sleep 60', false, stop.signal);
  setTimeout(() => stop.abort(), 800);
  const began = Date.now();
  await expect(running).rejects.toThrow('It was stopped.');
  expect(Date.now() - began).toBeLessThan(5000);
  await sleep(4000);
  expect(existsSync(join(folder, 'late.txt'))).toBe(false);
  expect(store.processes()).toEqual([]);
  store.close();
});
