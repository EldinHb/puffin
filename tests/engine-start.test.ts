import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { connectOrStart, endStarting, isHeld, START_TIMES } from '../src/app/engine-start.ts';
import type { Home } from '../src/app/home.ts';
import { eventually } from './engine-client.ts';

// How the app waits for an engine that is not ready yet, and what the window hears of that.

/** Takes the lock, writes down who it is, works or does nothing, and is ready after a while. */
const ENGINE = `
const { writeFileSync } = require('node:fs');
const { DatabaseSync } = require('node:sqlite');
const [, , folder, socket, how, after] = process.argv;
if (how === 'broken') process.exit(75);
const lock = new DatabaseSync(folder + '/engine.lock');
try { lock.exec('pragma busy_timeout = 5000; begin exclusive'); } catch { process.exit(1); }
writeFileSync(folder + '/engine.pid', String(process.pid));
if (how === 'busy') setInterval(() => { const until = Date.now() + 40; while (Date.now() < until); }, 50);
setTimeout(() => require('node:net').createServer(() => {}).listen(socket), Number(after));
process.on('exit', () => lock.close()); // Without this it is collected as garbage, which frees it.
`;
let home: Home;
let running: ChildProcess[];
const usual = { ...START_TIMES };
beforeEach(() => {
  const folder = realpathSync.native(mkdtempSync(join(tmpdir(), 'puffin-start-')));
  home = { folder, socketPath: join(folder, 'engine.sock'), key: '', agent: 'fake' };
  writeFileSync(join(folder, 'engine.js'), ENGINE);
  running = [];
  Object.assign(START_TIMES, { slow: 300, still: 60_000, long: 60_000 });
});
afterEach(async () => {
  Object.assign(START_TIMES, usual);
  for (const one of running) {
    if (one.exitCode !== null || one.signalCode !== null) continue;
    one.kill('SIGKILL');
    await once(one, 'exit');
  }
  rmSync(home.folder, { recursive: true });
});

function run(how: 'idle' | 'busy' | 'broken', after: number) {
  const engine = spawn(process.execPath, [join(home.folder, 'engine.js'), home.folder, home.socketPath, how, String(after)], { stdio: 'ignore' });
  running.push(engine);
  return engine;
}
const NEVER = 2 ** 30;

/** What the app does, with all that the window heard. */
function open(start: () => ChildProcess, stopped = new AbortController()) {
  const heard: [string, boolean][] = [];
  const socket = connectOrStart(home, stopped.signal, ({ message }, isStuck) => heard.push([message, isStuck]), start);
  return { heard, stopped, connected: socket.then((one) => (one?.destroy(), one !== null)) };
}
const never = (): ChildProcess => {
  throw new Error('It started another engine.');
};

test('an engine of another app that is still starting is waited for, and no other is started', async () => {
  run('busy', 1500);
  await eventually(() => expect(isHeld(home.folder)).toBe(true));
  const { heard, connected } = open(never);
  expect(await connected).toBe(true);
  expect(heard).toEqual([['Puffin is still getting ready.', false]]);
});

test('one that starts at once says nothing', async () => {
  START_TIMES.slow = 10_000;
  const { heard, connected } = open(() => run('idle', 0));
  expect(await connected).toBe(true);
  expect([heard, running.length]).toEqual([[], 1]);
});

test('when the one that is waited for ends, another is started', async () => {
  const first = run('idle', NEVER);
  await eventually(() => expect(isHeld(home.folder)).toBe(true));
  const { connected } = open(() => run('idle', 0));
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(running).toHaveLength(1);
  first.kill('SIGKILL');
  expect(await connected).toBe(true);
  expect(running).toHaveLength(2);
});

test('one that does nothing can be ended by the user, and then another starts', async () => {
  START_TIMES.still = 1500;
  let after = NEVER;
  const { heard, connected } = open(() => run('idle', after));
  await eventually(() => expect(heard).toEqual([['Puffin is still getting ready.', false], ['Puffin does not get ready.', true]]));
  after = 0;
  await endStarting(home);
  expect(await connected).toBe(true);
  expect(running).toHaveLength(2);
  expect(heard.at(-1)).toEqual(['Puffin is still getting ready.', false]); // The button is gone.
});

test('one that is busy is not called hanging, but after a long time the user can end it too', async () => {
  Object.assign(START_TIMES, { still: 2500, long: 6000 });
  const { heard, stopped, connected } = open(() => run('busy', NEVER));
  await eventually(() => expect(heard).toEqual([['Puffin is still getting ready.', false], ['Getting ready takes much longer than usual.', true]]));
  stopped.abort();
  expect(await connected).toBe(false);
});

test('one that cannot start says why, and nobody waits', async () => {
  const { connected } = open(() => run('broken', 0));
  await expect(connected).rejects.toThrow('The engine did not start.');
  expect(running).toHaveLength(1);
});

test('looking whether an engine has the folder leaves it free', () => {
  expect(isHeld(home.folder)).toBe(false);
  const path = join(home.folder, 'engine.lock');
  const lock = new DatabaseSync(path);
  expect(isHeld(home.folder)).toBe(false);
  lock.exec('begin exclusive');
  expect(isHeld(home.folder)).toBe(true);
  lock.exec('rollback');
  expect(isHeld(home.folder)).toBe(false);
  lock.exec('pragma busy_timeout = 0; begin exclusive');
  lock.close();
});
