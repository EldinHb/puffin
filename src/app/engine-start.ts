import { spawn, type ChildProcess } from 'node:child_process';
import { closeSync, existsSync, openSync } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { host } from '../platform/index.ts';
import { ProblemError, type Problem } from '../protocol/index.ts';
import { withoutNodeSettings } from '../system/node-settings.ts';
import { startProblem } from '../system/problems.ts';
import { endEngine, enginePid } from './engine-process.ts';
import type { Home } from './home.ts';

// Finds the engine, or starts it. There is one for each data folder: it holds a lock from before it is ready until it
// ends. While something holds that, another engine could only be refused, so then this waits.

/** In milliseconds. */
export const START_TIMES = {
  look: 50,
  /** Then the window says that it takes a while. */
  slow: 3000,
  /** One that does nothing for this long hangs. */
  still: 10_000,
  /** One that is busy for this long can still be ended by the user. */
  long: 120_000,
};

const NOT_READY: Problem = {
  code: 'offline',
  message: 'Puffin is still getting ready.',
  fix: 'It puts things in order from last time. It opens by itself, so you do not have to do anything.',
};
const RESTART_OR_WAIT = 'Waiting a little longer can be enough. Or restart the engine, then it begins again.';
const HANGS_AT_START: Problem = {
  code: 'engine-hangs',
  message: 'Puffin is not ready yet, and nothing seems to happen.',
  fix: `It can be waiting for your disk or for another program. ${RESTART_OR_WAIT}`,
};
const TAKES_LONG: Problem = { code: 'engine-hangs', message: 'Getting ready takes much longer than usual.', fix: RESTART_OR_WAIT };
/** Nothing is ended on a guess, so then there is no button. */
const TAKES_LONG_ELSEWHERE: Problem = {
  code: 'offline',
  message: 'Getting ready takes much longer than usual.',
  fix: 'Something else uses the data of Puffin, and Puffin cannot tell for certain what it is. It opens as soon as that is done. If it stays like this, restart your computer.',
};

export const didNotStart = (home: Home): Problem => ({
  code: 'offline',
  message: 'The engine did not start.',
  fix: `Puffin keeps trying. The reason is at the end of ${join(home.folder, 'engine.log')}.`,
});

/** The engine that this app started last. */
let started: ChildProcess | null = null;
/** The user ended this one. */
let ended: ChildProcess | null = null;
const isRunning = (engine: ChildProcess | null) => engine?.pid !== undefined && engine.exitCode === null && engine.signalCode === null;

/**
 * Null when nobody waits any more. `onWait` hears why it takes long, each time that this changes, and whether the user
 * may end the engine for that.
 */
export async function connectOrStart(home: Home, stopped: AbortSignal, onWait: (problem: Problem, isStuck: boolean) => void, start: (home: Home) => ChildProcess = startEngine): Promise<Socket | null> {
  let told: Problem | null = null;
  const tell = (problem: Problem) => problem !== told && onWait((told = problem), problem.code === 'engine-hangs');
  // They count what this was awake for, because a computer can sleep.
  let waited = 0;
  let still = 0;
  let sinceLook = 0;
  let last = performance.now(); // The clock of the computer can be set back.
  let used: string | null = null;
  let isFound = false;
  /** The one that this started or waited for. Only when that one ended, there is a reason to tell. */
  let engine = isRunning(started) ? started : null;
  while (!stopped.aborted) {
    const socket = await tryConnect(home.socketPath);
    if (socket) return socket;

    // One that holds the lock can be from another app, or from before an update. Or it is just ending.
    if (!isRunning(engine) && !isHeld(home.folder)) {
      if (engine && engine !== ended) {
        const { code, message, fix } = startProblem(engine.exitCode, home.folder) ?? didNotStart(home);
        throw new ProblemError(code, message, fix);
      }
      engine = started = start(home);
      waited = still = 0;
      if (told) tell(NOT_READY);
    }

    const passed = Math.min(performance.now() - last, 1000);
    last = performance.now();
    waited += passed;
    still += passed;
    sinceLook += passed;
    if (sinceLook >= 1000) {
      sinceLook = 0;
      const pid = await enginePid(home);
      isFound = pid !== null;
      const uses = pid === null ? null : await host.processorTimeOfAll(pid); // It can wait for a git that it started.
      if (uses === null || uses !== used) still = 0; // Who cannot be found is not called still.
      used = uses;
    }
    if (still >= START_TIMES.still) tell(HANGS_AT_START);
    else if (waited >= START_TIMES.long) tell(isFound || isRunning(engine) ? TAKES_LONG : TAKES_LONG_ELSEWHERE);
    else if (waited >= START_TIMES.slow) tell(NOT_READY);
    await sleep(START_TIMES.look);
  }
  return null;
}

/** Ends the engine at once, also one that is not ready yet. */
export async function endStarting(home: Home) {
  // As soon as it is gone, `connectOrStart` starts another in its place. That one stays.
  const mine = isRunning(started) ? started : null;
  ended = mine;
  const pid = await enginePid(home);
  if (pid !== null && (started === mine || pid !== started?.pid)) await endEngine(home, pid);
  if (mine && isRunning(mine)) host.end(mine.pid!); // It did not come as far as writing down who it is.
}

/** Whether an engine has this data folder. It asks for a moment, and never waits. */
export function isHeld(folder: string): boolean {
  const path = join(folder, 'engine.lock');
  if (!existsSync(path)) return false;
  let lock: DatabaseSync | undefined;
  try {
    lock = new DatabaseSync(path, { readOnly: true, timeout: 0 });
    lock.prepare('select count(*) from sqlite_schema').get();
    return false;
  } catch (error) {
    return ((error as { errcode?: number }).errcode ?? 0) % 256 === BUSY; // Of anything else the engine says itself what is wrong.
  } finally {
    lock?.close();
  }
}
const BUSY = 5;

function tryConnect(path: string): Promise<Socket | null> {
  return new Promise((resolve) => {
    const socket = connect(path);
    socket.once('connect', () => resolve(socket));
    socket.once('error', () => resolve(null));
  });
}

/** The engine is a process of its own, so that agents go on when the app quits. */
export function startEngine({ folder, socketPath, agent }: Home, task?: 'start-fresh') {
  const log = openSync(join(folder, 'engine.log'), 'a', 0o600);
  const script = join(import.meta.dirname, 'engine.js');
  const engine = spawn(process.execPath, [script, folder, socketPath, agent, ...(task ? [task] : [])], {
    cwd: folder,
    detached: true,
    stdio: ['ignore', task ? 'pipe' : log, log],
    env: { ...withoutNodeSettings(process.env), ELECTRON_RUN_AS_NODE: '1' },
  });
  closeSync(log);
  engine.on('error', (error) => console.error(error));
  engine.unref();
  return engine;
}
