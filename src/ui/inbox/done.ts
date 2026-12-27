import { toProblem, type Done, type Problem } from '../../protocol/index.ts';
import { engineState, onBack, onDone, request } from '../client.ts';
import { createStore } from '../lib/store.ts';
import { doneIn, stretchesOf, type Stretch } from './stretches.ts';

// What was done, newest first. It can be long, so it is asked for when somebody wants to see it, and then kept up to date.

interface All {
  /** Null until it is there. */
  done: Done[] | null;
  problem: Problem | null;
}

export const allDone = createStore<All>({ done: null, problem: null });
/** The stretch that the Inbox shows. Null when it shows what waits. */
export const shownStretch = createStore<Stretch | null>(null);

let isWanted = false;
let isAsking = false;

async function load() {
  if (isAsking || engineState().connection !== 'online') return;
  isAsking = true;
  try {
    const { all } = await request('listDone', {});
    allDone.set({ done: all, problem: null });
  } catch (error) {
    allDone.set((now) => ({ ...now, problem: toProblem(error) }));
  } finally {
    isAsking = false;
  }
}

/** From now on it is there. Also for trying it again. */
export function wantDone() {
  isWanted = true;
  if (!allDone.get().done || allDone.get().problem) void load();
}

onBack(() => isWanted && void load());
onDone((one) => allDone.set((now) => (now.done ? { ...now, done: [one, ...now.done.filter(({ id }) => id !== one.id)].sort((a, b) => b.at - a.at) } : now)));

/** Those in which something was done. */
export const filled = (done: Done[], now: number): Stretch[] => {
  const { summary } = engineState();
  return summary ? stretchesOf(summary, now).filter((stretch) => doneIn(done, stretch).length) : [];
};

export const isSameStretch = (one: Stretch, other: Stretch | null) => other !== null && one.since === other.since && (one.until === other.until || other.until === null);

/** A stretch that went on when the user opened it can have ended since. */
export const asNow = (stretch: Stretch, now: number) => filled(allDone.get().done ?? [], now).find((one) => isSameStretch(one, stretch)) ?? stretch;
