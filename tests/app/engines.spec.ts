import { expect, test } from '@playwright/test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Browsing } from './browsing.ts';
import { makeHome, Puffin, removeHome } from './driver.ts';
import { enginesOf } from './engines.ts';

// What a test ends after itself. A signal to the wrong process ends the run, or a program of the user.

test('only an engine of the own data folder is ended, whatever engine.pid says', async () => {
  const puffin = new Puffin(makeHome());
  const other = makeHome();
  const script = join(other, 'engine.js');
  writeFileSync(script, `console.log('up'); setInterval(() => {}, 1e6);`);
  const start = async (...args: string[]) => {
    const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'inherit'] });
    await once(child.stdout, 'data');
    return child;
  };
  const mine = await start(script, puffin.home);
  const theirs = await start(script, other);
  const unrelated = await start('-e', `console.log('up'); setInterval(() => {}, 1e6);`, puffin.home);
  try {
    expect(enginesOf(puffin.home)).toEqual([mine.pid]);
    writeFileSync(join(puffin.home, 'engine.pid'), ''); // Caught while it was being written.
    const gone = once(mine, 'exit');
    puffin.endEngine();
    await gone;
    writeFileSync(join(puffin.home, 'engine.pid'), String(theirs.pid)); // Left behind, and now another program.
    puffin.endEngine();
    await expect.poll(() => enginesOf(puffin.home)).toEqual([]);
    expect([theirs.exitCode, theirs.signalCode, unrelated.exitCode, unrelated.signalCode]).toEqual([null, null, null, null]);
  } finally {
    for (const child of [mine, theirs, unrelated]) child.kill('SIGKILL');
    rmSync(puffin.home, { recursive: true, force: true });
    removeHome(other);
  }
});

test('waiting for an engine to end does not wait for the one that takes its place', async () => {
  const browsing = new Browsing();
  const script = join(browsing.home, 'engine.js');
  // As an app that is still open does: as soon as it is asked to end, there is another for the same folder. One that
  // a failed test left goes by itself.
  writeFileSync(script, `
    process.on('SIGTERM', () => {
      require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120_000)', __filename, process.argv[2]], { detached: true, stdio: 'ignore' }).on('spawn', () => process.exit());
    });
    console.log('up'); setInterval(() => {}, 1e6);`);
  const first = spawn(process.execPath, [script, browsing.home], { stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    await once(first.stdout, 'data');
    await browsing.endEngine();
    expect(enginesOf(browsing.home)).toHaveLength(1);
    expect(enginesOf(browsing.home)).not.toContain(first.pid);
  } finally {
    first.kill('SIGKILL');
    for (const pid of enginesOf(browsing.home)) process.kill(pid, 'SIGKILL');
    removeHome(browsing.home);
  }
});
