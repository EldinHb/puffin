import type { Host } from '../plugin-api/index.ts';

// The system does not always say what changed on the disk. So what is on the screen is also looked at by itself.

/** How often it looks by itself, in milliseconds, and how much longer than one look took. */
const EVERY = 2000;
const SHARE = 20;
/** The same after something that can have changed files, such as a command in a terminal. */
const SOON = 250;
const SOON_SHARE = 4;
/** `sees` can miss something. After this long it looks in full all the same. */
const SURE = 30_000;

export interface Looking {
  /** Something changed, so look in full. */
  again: () => void;
  end: () => void;
}

/**
 * Runs `look` when it is asked, once for all who ask meanwhile and never two at a time, and by itself for as long
 * as this goes on. With `sees`, which is cheaper and says whether anything can be different, only when that says
 * so. While the window is hidden it only does what it is asked with `again`. All of it waits in proportion to what the last one took, so that a very large repository stays light.
 */
export function looking(host: Pick<Host, 'onActed' | 'isInView'>, look: () => Promise<void>, failed: (error: unknown) => void, sees?: (isAsked: boolean) => Promise<boolean>): Looking {
  let hasEnded = false;
  let isRunning = false;
  let wanted: 'all' | 'glance' | null = null;
  let timer: NodeJS.Timeout | undefined;
  const all = { at: Date.now(), took: 0 };
  const glance = sees ? { at: Date.now(), took: 0 } : all;
  const after = ({ at, took }: typeof all, least: number, share: number) => at + Math.max(least, share * took);

  const plan = () => {
    if (hasEnded || isRunning) return;
    clearTimeout(timer);
    if (wanted !== 'all' && !host.isInView()) return; // It is told when the window is back.
    const byItself = Math.min(after(glance, EVERY, SHARE), after(all, sees ? SURE : EVERY, SHARE));
    // In a very large repository, git gets no more than half of the time.
    const due = wanted === 'all' ? after(all, 0, 1) : wanted ? Math.min(byItself, after(glance, SOON, SOON_SHARE)) : byItself;
    timer = setTimeout(() => void run(), Math.max(0, due - Date.now()));
  };
  const timed = async <T>(one: typeof all, work: () => Promise<T>) => {
    const began = Date.now();
    try {
      return await work();
    } finally {
      one.at = Date.now();
      one.took = one.at - began;
    }
  };
  const run = async () => {
    if (wanted !== 'all' && !host.isInView()) return;
    isRunning = true;
    const isAsked = wanted !== null;
    const isSure = !sees || wanted === 'all' || Date.now() >= after(all, SURE, SHARE);
    wanted = null;
    try {
      if ((isSure || (await timed(glance, () => sees(isAsked)))) && !hasEnded) await timed(all, look);
    } catch (error) {
      if (!hasEnded) failed(error);
    }
    isRunning = false;
    plan();
  };
  const ask = (what: 'all' | 'glance') => {
    if (wanted !== 'all') wanted = what;
    plan();
  };
  const stop = host.onActed(() => ask('glance'));
  plan();
  return {
    again: () => ask('all'),
    end() {
      hasEnded = true;
      clearTimeout(timer);
      stop();
    },
  };
}
