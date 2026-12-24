import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import type { Home } from './home.ts';

const run = promisify(execFile);

/** How often it asks for a sign of life, in milliseconds. */
const ASK_EVERY = 1000;
/** This many times without one, and the engine hangs. It counts times and not the clock, because a computer can sleep. */
const QUIET = 4;
/** An engine that is busy may take this many. */
const QUIET_BUT_BUSY = 10;

/**
 * Notices that the engine hangs. Anything it sends is a sign of life. One that sends nothing but uses
 * the processor may only be busy, so that one gets longer.
 */
export function watch(home: Home, ask: () => void, onChange: (isStuck: boolean) => void) {
  let quiet = 0;
  let isStuck = false;
  let used: string | null = null;
  const look = async () => {
    if (quiet++ === 0) ask();
    if (isStuck || quiet < QUIET - 1) return;
    const before = used;
    used = await processorTime(home);
    const isBusy = before !== null && used !== null && used !== before;
    // The first look only notes how much it used. A sign of life can have come in the meantime.
    if (quiet < (isBusy ? QUIET_BUT_BUSY : QUIET)) return;
    isStuck = true;
    onChange(true);
  };
  const timer = setInterval(() => void look(), ASK_EVERY);
  return {
    sign: () => {
      quiet = 0;
      used = null;
      if (!isStuck) return;
      isStuck = false;
      onChange(false);
    },
    stop: () => clearInterval(timer),
  };
}

/** Ends the engine at once, also one that does not listen any more. */
export async function endEngine(home: Home) {
  const pid = await enginePid(home);
  if (pid === null) return;
  process.kill(pid, 'SIGKILL');
  while ((await enginePid(home)) !== null) await sleep(50);
}

/** Null when the process with the number that the engine wrote down is not an engine of this data folder. */
async function enginePid(home: Home): Promise<number | null> {
  try {
    const pid = Number(readFileSync(join(home.folder, 'engine.pid'), 'utf8'));
    if (!Number.isInteger(pid) || pid <= 1) return null;
    const { stdout } = await run('/bin/ps', ['-ww', '-o', 'stat=,command=', '-p', String(pid)]);
    const isEngine = stdout.includes('engine.js') && stdout.includes(home.socketPath) && !stdout.trimStart().startsWith('Z');
    return isEngine ? pid : null;
  } catch {
    return null;
  }
}

async function processorTime(home: Home): Promise<string | null> {
  const pid = await enginePid(home);
  if (pid === null) return null;
  return run('/bin/ps', ['-o', 'time=', '-p', String(pid)]).then(({ stdout }) => stdout, () => null);
}
