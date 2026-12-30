import { execFile } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import { getPriority, platform } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';
import { runCommand } from '../src/engine/run-command.ts';
import { makeQuiet, spawnRecorded } from '../src/engine/leftovers.ts';
import type { Store } from '../src/engine/store.ts';
import type { Worktree } from '../src/protocol/index.ts';
import { copiesOf, gitIn, home, write } from './worktree-client.ts';

test.skipIf(platform() !== 'darwin')('tests in the sandbox cannot let macOS start a program outside it', async () => {
  const top = join(home, 'one-copy');
  mkdirSync(top);
  gitIn(top, 'init', '-q');
  const label = `test.puffin.${process.pid}.${Date.now()}`;
  const [byApp, byJob] = [join(home, 'by-app'), join(home, 'by-job')];
  write('Try.app/Contents/Info.plist', `<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>run</string><key>CFBundleIdentifier</key><string>${label}.app</string><key>CFBundlePackageType</key><string>APPL</string><key>LSBackgroundOnly</key><true/></dict></plist>`, top);
  write('Try.app/Contents/MacOS/run', `#!/bin/sh\ntouch '${byApp}'\n`, top);
  chmodSync(join(top, 'Try.app/Contents/MacOS/run'), 0o755);
  const store = { addProcess: () => {}, removeProcess: () => {}, write: (work: () => void) => work() } as unknown as Store;
  try {
    const { output } = await runCommand(store, { top, folder: top } as Worktree, `/usr/bin/open -g Try.app; /bin/launchctl submit -l ${label} -- /usr/bin/touch '${byJob}'; echo works > made.txt; cat made.txt`, true, new AbortController().signal);
    expect(output).toMatch(/works\n$/);
    await sleep(2000); // What macOS starts takes a moment.
    expect([existsSync(byApp), existsSync(byJob)]).toEqual([false, false]);
  } finally {
    await promisify(execFile)('/bin/launchctl', ['remove', label]).catch(() => {}); // It is not there, as it should be.
  }
});

const noStore = { addProcess: () => {}, removeProcess: () => {}, write: (work: () => void) => work(), isOpen: true } as unknown as Store;

test('what a team runs lets everything else go first, one after another', async () => {
  const copies = copiesOf(noStore);
  const copy = { top: home, folder: home } as Worktree;
  const run = (command: string, signal = new AbortController().signal, isQuiet = true) => copies.run(copy, command, false, signal, isQuiet ? { chatId: 'lead', what: 'tests', waitsFor: () => {} } : undefined);
  // Also what it starts itself.
  const own = getPriority();
  const priority = "node -e 'process.exitCode = require(\"os\").getPriority() === 10 ? 0 : 1'";
  expect([(await run(priority)).hasWorked, (await run(priority, undefined, false)).hasWorked]).toEqual([true, own === 10]);
  expect(getPriority()).toBe(own);

  const alone = 'test ! -e busy && touch busy && sleep 0.3 && rm busy';
  const stop = new AbortController();
  const [first, second, stopped] = [run(alone), run(alone), run('touch never', stop.signal)];
  stop.abort();
  await expect(stopped).rejects.toThrow('It was stopped.');
  expect((await Promise.all([first, second])).map(({ hasWorked }) => hasWorked)).toEqual([true, true]);
  expect((await run('test ! -e never')).hasWorked).toBe(true);
});

test('an agent of a team gets its priority before it begins', async () => {
  const child = spawnRecorded('node', ['-e', 'console.log(require("os").getPriority())'], {}, makeQuiet);
  let said = '';
  for await (const piece of child.stdout) said += String(piece);
  expect(said.trim()).toBe('10');
});
