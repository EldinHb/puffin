import type { Clock } from '../plugins/schedules/engine.ts';
import { lastTime, nextTimes, wallAt } from '../plugins/schedules/when.ts';
import type { Summary } from '../protocol/index.ts';
import type { Store } from './store.ts';

// When it is time to tell the user what waits and what was done without them, and the stretches between those times.
// What waits is not counted here: the window knows that, and what the user has in front of them.

const NAME = 'summary';
/** How often it looks whether the user travelled. */
const LOOK = 15_000;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const EVERY_DAY = [1, 2, 3, 4, 5, 6, 7];

interface Stored extends Pick<Summary, 'isOn' | 'times' | 'since' | 'due'> {
  /** Times up to here had their turn. */
  after: number;
}

/** The moment at which the clock on the wall shows this, and the first one when the clock is set back over it. It asks nothing of now, so the same time is always the same moment. */
function momentAt(wall: number, zone: string): number {
  let moment = wall * MINUTE;
  for (let tries = 0; tries < 2; tries++) moment -= (wallAt(moment, zone) - wall) * MINUTE; // Twice, for when the clock changed in between.
  const before = moment - DAY;
  const first = wall * MINUTE - (wallAt(before, zone) * MINUTE - before);
  return first < moment && wallAt(first, zone) === wall ? first : moment;
}

export class Summaries {
  private one: Stored;
  private next = 0;
  private lookedAt = 0;
  private told = '';

  constructor(
    private readonly store: Store,
    private readonly clock: Pick<Clock, 'now' | 'zone'>,
  ) {
    const kept = store.setting(NAME);
    const times = ['09:00', '14:00'];
    this.one = kept === null ? { isOn: true, times, due: null, ...this.fresh(times) } : (JSON.parse(kept) as Stored);
    this.look();
  }

  /** For the window. */
  shown(): Summary {
    const { isOn, times, since, due } = this.one;
    return { isOn, times, since, next: this.next, done: this.store.countDone(since), due };
  }

  set(isOn: boolean, times: string[]) {
    // A new time that is behind us already today has its turn tomorrow.
    this.put({ ...this.one, isOn, times: [...new Set(times)].sort(), after: this.clock.now(), due: isOn ? this.one.due : null });
  }

  seen(until: number) {
    if (this.one.due?.until === until) this.put({ ...this.one, due: null });
  }

  /** Also after sleep, and when Puffin was not running. Call it often: mostly it does nothing. */
  look() {
    const now = this.clock.now();
    if (now >= this.lookedAt && now < Math.min(this.next, this.lookedAt + LOOK)) return;
    const { isOn, times, since, after, due } = this.one;
    const last = this.lastOf(times);
    if (since > now || after > now) this.put({ ...this.one, due: null, ...this.fresh(times) }); // The clock was set back.
    else if (last > after) {
      const from = due?.since ?? since; // The one before was not told, so this is one for both.
      this.put({ ...this.one, since: last, after: last, due: isOn ? { since: from, until: last, done: this.store.countDone(from, last) } : null });
    } else this.tell();
  }

  /** Something was done, or a time came. */
  tell() {
    this.lookedAt = this.clock.now();
    const wall = this.wall();
    // The second one is for when the clock on the wall shows the first one again.
    const moments = this.one.times.flatMap((time) => nextTimes(daily(time), wall, 2).map((next) => momentAt(next, this.clock.zone())));
    this.next = Math.min(...moments.filter((moment) => moment > this.lookedAt));
    const summary = this.shown();
    if (JSON.stringify(summary) === this.told) return;
    this.told = JSON.stringify(summary);
    this.store.announce({ type: 'summary', summary });
  }

  private put(one: Stored) {
    this.store.write(() => {
      this.store.setSetting(NAME, JSON.stringify(one));
      this.one = one;
      this.tell();
    });
  }

  private wall = () => wallAt(this.clock.now(), this.clock.zone());
  private fresh = (times: string[]) => ({ since: this.lastOf(times), after: this.lastOf(times) });

  private lastOf(times: string[]): number {
    const wall = this.wall();
    return momentAt(Math.max(...times.map((time) => lastTime(daily(time), -Infinity, wall)!)), this.clock.zone());
  }
}

const daily = (time: string) => ({ kind: 'days' as const, days: EVERY_DAY, time });
