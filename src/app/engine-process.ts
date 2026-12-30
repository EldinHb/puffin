import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { host } from '../platform/index.ts';
import type { Home } from './home.ts';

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

/** Ends this engine at once, also one that does not listen any more. */
export async function endEngine(home: Home, pid: number) {
  if (!(await isEngine(home, pid))) return;
  host.end(pid);
  while (await isEngine(home, pid)) await sleep(50); // Only this one: another can be starting in its place.
}

/** Null when nobody can be sure which process is the engine of this data folder. */
export async function enginePid(home: Home): Promise<number | null> {
  const written = writtenPid(home);
  if (written !== null && (await isEngine(home, written))) return written;
  // One of an earlier version only writes it down when it is ready. It has the lock already. Whoever else has that file
  // open can be the one that holds it, so then nobody knows.
  const [holder, ...others] = ((await host.openedBy(join(home.folder, 'engine.lock'))) ?? []).filter((pid) => pid !== process.pid);
  return holder !== undefined && !others.length && (await isEngine(home, holder)) ? holder : null;
}

function writtenPid(home: Home): number | null {
  try {
    const pid = Number(readFileSync(join(home.folder, 'engine.pid'), 'utf8'));
    return Number.isInteger(pid) && pid > 1 ? pid : null;
  } catch {
    return null;
  }
}

async function isEngine(home: Home, pid: number) {
  const command = await host.commandOf(pid);
  return command !== null && command.includes('engine.js') && command.includes(home.socketPath);
}

/** How much it used until now. Null when it is not there. */
async function processorTime(home: Home): Promise<string | null> {
  const pid = await enginePid(home);
  return pid === null ? null : host.processorTime(pid);
}
