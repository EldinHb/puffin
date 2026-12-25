import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { uptime } from 'node:os';
import type { Store } from './store.ts';

// Counts the days on which Puffin ran. What it keeps for the user stays that many days, and not days of
// the calendar: someone who was away for three weeks still finds it, and a clock that jumps changes nothing.

/** Of one data folder. Another one, such as of a test, can look in the same kept place and has its own count. */
export interface Days {
  id: string;
  count: number;
  /** How much of the next day is over, in milliseconds. */
  passed?: number;
}

interface Counted extends Omit<Days, 'passed'> {
  /** When the last day was counted, by the clock and by how long the computer was on. */
  at: number;
  up: number;
  boot: string;
}

/** A whole one: someone who starts an hour earlier than yesterday keeps things longer, and nobody shorter. */
export const A_DAY = 24 * 60 * 60 * 1000;

/** Changes with every start of the computer. */
function bootId(): string {
  try {
    return execFileSync('/usr/sbin/sysctl', ['-n', 'kern.bootsessionuuid'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
}
let boot: string | null = null;

/** Call it now and then. One call never counts more than one day. */
export function countDays(store: Pick<Store, 'setting' | 'setSetting'>, now = { at: Date.now(), up: uptime() * 1000, boot: (boot ??= bootId()) }): Days {
  const text = store.setting('days');
  const last: Counted = text ? (JSON.parse(text) as Counted) : { id: randomUUID(), count: 0, ...now };
  // How long the computer is on does not jump, so the clock only counts when it was off in between.
  const passed = last.boot !== '' && last.boot === now.boot ? now.up - last.up : now.at - last.at;
  const isNext = passed >= A_DAY;
  const { id, count } = { ...last, count: last.count + (isNext ? 1 : 0) };
  // A clock that went back begins again from here.
  if (!text || isNext || passed < 0) store.setSetting('days', JSON.stringify({ id, count, ...now } satisfies Counted));
  return { id, count, passed: isNext ? 0 : Math.max(0, passed) };
}
