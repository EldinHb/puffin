import type { Done, Summary } from '../../protocol/index.ts';
import type { IconName } from '../icons/icons.ts';
import { plural } from '../lib/text.ts';

// "For your information": the stretches between two summaries, and the words for what was done in one.

/** From `since` on, and before `until`. That is null for the one that is going on. */
export interface Stretch {
  since: number;
  until: number | null;
}

const daysBefore = (time: number, days: number) => {
  const day = new Date(time);
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() - days).getTime();
};

/** When there was a summary before this moment, by the times that are set now. */
function timeBefore(moment: number, times: string[]): number {
  for (const days of [0, 1]) {
    const start = new Date(daysBefore(moment, days));
    const all = times.map((time) => {
      const [hour, minute] = time.split(':').map(Number);
      return new Date(start.getFullYear(), start.getMonth(), start.getDate(), hour, minute).getTime();
    });
    const last = Math.max(...all.filter((one) => one < moment));
    if (Number.isFinite(last)) return last;
  }
  return daysBefore(moment, 1);
}

/** The one that is going on, those that ended today, the rest of yesterday, and all before that. */
export function stretchesOf({ since, times }: Pick<Summary, 'since' | 'times'>, now: number): Stretch[] {
  const all: Stretch[] = [{ since, until: null }];
  let until = since;
  while (until > daysBefore(now, 0)) {
    const before = timeBefore(until, times);
    all.push({ since: before, until });
    until = before;
  }
  const yesterday = daysBefore(now, 1);
  if (until > yesterday) {
    all.push({ since: yesterday, until });
    until = yesterday;
  }
  all.push({ since: 0, until });
  return all;
}

export const doneIn = (done: Done[], { since, until }: Stretch) => done.filter(({ at }) => at >= since && at < (until ?? Infinity));

const clock = (time: number) => new Date(time).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

/** "today" is null, because then the time says enough. */
function dayOf(time: number, now: number): string | null {
  if (time >= daysBefore(now, 0)) return null;
  return time >= daysBefore(now, 1) ? 'yesterday' : new Date(time).toLocaleDateString('en-GB', { weekday: 'long' });
}

export function nameOfStretch({ since, until }: Stretch, now: number): string {
  const day = dayOf(since, now);
  if (until === null) return `Since ${day ? `${day} ` : ''}${clock(since)}`;
  if (since === 0) return 'Older';
  if (since === daysBefore(now, 1) && until <= daysBefore(now, 0)) return until === daysBefore(now, 0) ? 'Yesterday' : `Yesterday until ${clock(until)}`;
  const name = `${day ? `${day} ` : ''}${clock(since)} to ${day && !dayOf(until, now) ? 'today ' : ''}${clock(until)}`;
  return name[0]!.toUpperCase() + name.slice(1);
}

/** Below its name: "Sunday 27 December". */
export const dateOf = ({ since }: Stretch) => (since === 0 ? 'Of the last 30 days' : new Date(since).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }).replace(',', ''));

/** The time, and in the oldest stretch the day too. */
export const timeOf = ({ at }: Done, { since }: Stretch) => (since === 0 ? `${new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}, ${clock(at)}` : clock(at));

// ---- What was done ----

type What = Done['what'];
const pulls = (count: number) => plural(count, 'pull request');
const GROUPS: { what: What; icon: IconName; text: (count: number) => string }[] = [
  { what: 'approve', icon: 'check_circle', text: (count) => `Approved ${pulls(count)}` },
  { what: 'merge', icon: 'merge', text: (count) => `Merged ${pulls(count)}` },
  { what: 'auto-merge', icon: 'merge', text: (count) => `Turned on auto merge for ${pulls(count)}` },
  { what: 'no-auto-merge', icon: 'merge', text: (count) => `Turned off auto merge for ${pulls(count)}` },
  { what: 'ready', icon: 'visibility', text: (count) => `Marked ${pulls(count)} as ready for review` },
  { what: 'update-branch', icon: 'arrow_upward', text: (count) => `Updated the branch of ${pulls(count)}` },
  { what: 'push', icon: 'arrow_upward', text: (count) => `Pushed ${count === 1 ? 'once' : `${count} times`}` },
  { what: 'answer', icon: 'forum', text: (count) => `Answered ${plural(count, 'comment')}` },
  { what: 'reply', icon: 'forum', text: (count) => `You answered ${plural(count, 'comment')}` },
  { what: 'review', icon: 'checklist', text: (count) => `Posted ${plural(count, 'review')}` },
  { what: 'open', icon: 'merge', text: (count) => `Opened ${pulls(count)}` },
  { what: 'link', icon: 'merge', text: (count) => `Added a link to ${pulls(count)}` },
  { what: 'solve', icon: 'check', text: (count) => `Marked ${plural(count, 'thread')} as solved` },
  { what: 'reopen', icon: 'undo', text: (count) => `Opened ${plural(count, 'thread')} again` },
  { what: 'ask-review', icon: 'visibility', text: (count) => `Asked for ${plural(count, 'review')}` },
  { what: 'command', icon: 'terminal', text: (count) => `Ran ${plural(count, 'command')} that ${count === 1 ? 'sends' : 'send'} something` },
  { what: 'send', icon: 'extension', text: (count) => `Plugins sent ${plural(count, 'thing')} for you` },
  { what: 'ask', icon: 'extension', text: (count) => `Plugins asked an agent ${count === 1 ? 'once' : `${count} times`}` },
  { what: 'read', icon: 'visibility', text: (count) => `Reviewed ${pulls(count)}, and posted nothing` },
  { what: 'run', icon: 'schedule', text: (count) => `${plural(count, 'scheduled run')} went well` },
];

export interface DoneGroup {
  what: What;
  icon: IconName;
  text: string;
  all: Done[];
}

export const groupsOf = (done: Done[]): DoneGroup[] =>
  GROUPS.flatMap(({ what, icon, text }) => {
    const all = done.filter((one) => one.what === what);
    return all.length ? [{ what, icon, text: text(all.length), all }] : [];
  });

export const wereDone = (count: number) => `${plural(count, 'thing')} ${count === 1 ? 'was' : 'were'} done`;
export const needYou = (count: number) => `${plural(count, 'thing')} ${count === 1 ? 'needs' : 'need'} you`;

/** The notification of a summary. Null when there is nothing to say. */
export function summaryNotice(waiting: number, done: number): { title: string; text: string } | null {
  if (!waiting && !done) return null;
  return { title: waiting ? needYou(waiting) : 'Nothing needs you', text: done ? `${wereDone(done)} without you` : 'Nothing was done without you' };
}
