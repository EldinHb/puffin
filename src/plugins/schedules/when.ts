import type { Moment, When } from './contract.ts';

// When a schedule has its turn. All of it is in minutes on the clock on the wall, as if there were no
// time zones: 09:00 is 09:00 where the user is.

const HOUR = 60;
const DAY = 24 * HOUR;
/** Longer than between any two times of one schedule, in days. */
const LONGEST = 33;

export const minutesOf = (moment: Moment) => Date.parse(`${moment}Z`) / 60_000;
export const momentOf = (minutes: number): Moment => new Date(minutes * 60_000).toISOString().slice(0, 16);

const formats = new Map<string, Intl.DateTimeFormat>();

/** What the clock on the wall shows in this time zone. */
export function wallAt(now: number, zone: string): number {
  let format = formats.get(zone);
  if (!format) formats.set(zone, (format = new Intl.DateTimeFormat('en', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' })));
  const parts = Object.fromEntries(format.formatToParts(now).map(({ type, value }) => [type, Number(value)]));
  return Date.UTC(parts.year!, parts.month! - 1, parts.day, parts.hour, parts.minute) / 60_000;
}

const timeOf = (time: string) => Number(time.slice(0, 2)) * HOUR + Number(time.slice(3));
/** 1 is Monday. */
const weekday = (day: number) => ((((day + 3) % 7) + 7) % 7) + 1;

/** All times that belong to this day, in order. Some can be after midnight. */
function timesOf(when: When, day: number): number[] {
  const start = day * DAY;
  switch (when.kind) {
    case 'days':
      return when.days.includes(weekday(day)) ? [start + timeOf(when.time)] : [];
    case 'hours': {
      if (!when.days.includes(weekday(day))) return [];
      const from = when.between ? timeOf(when.between.from) : 0;
      let to = when.between ? timeOf(when.between.to) : DAY - 1;
      if (to < from) to += DAY;
      return Array.from({ length: Math.floor((to - from) / (when.every * HOUR)) + 1 }, (_, index) => start + from + index * when.every * HOUR);
    }
    case 'month': {
      const date = new Date(start * 60_000);
      const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
      return date.getUTCDate() === Math.min(when.day, last) ? [start + timeOf(when.time)] : [];
    }
    case 'once':
      return start === minutesOf(`${when.date}T00:00`) ? [start + timeOf(when.time)] : [];
  }
}

/** The last time up to now that is later than `after`, or null. Whatever lies between is not made up for. */
export function lastTime(when: When, after: number, now: number): number | null {
  if (when.kind === 'once') {
    const time = minutesOf(`${when.date}T${when.time}`);
    return time > after && time <= now ? time : null;
  }
  const today = Math.floor(now / DAY);
  for (let day = today; day >= today - LONGEST && (day + 2) * DAY > after; day--) {
    const found = timesOf(when, day).filter((time) => time > after && time <= now).at(-1);
    if (found !== undefined) return found;
  }
  return null;
}

/** The first times after this one. */
export function nextTimes(when: When, after: number, count = 1): number[] {
  if (when.kind === 'once') {
    const time = minutesOf(`${when.date}T${when.time}`);
    return time > after ? [time] : [];
  }
  const found = new Set<number>();
  const today = Math.floor(after / DAY);
  // One day more, because a night can begin before another one ends.
  for (let day = today - 1, enough = Infinity; day <= today + LONGEST * count && day <= enough; day++) {
    for (const time of timesOf(when, day)) if (time > after) found.add(time);
    if (found.size >= count && enough === Infinity) enough = day + 1;
  }
  return [...found].sort((a, b) => a - b).slice(0, count);
}

const NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

function daysInWords(days: number[]): string {
  const all = [...new Set(days)].sort((a, b) => a - b);
  if (all.length === 7) return 'Every day';
  if (all.join('') === '12345') return 'Weekdays';
  if (all.join('') === '67') return 'Weekends';
  const names = all.map((day) => `${NAMES[day - 1]}s`);
  return names.length === 1 ? names[0]! : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

export const dateInWords = (moment: Moment, withYear = false) =>
  new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'long', ...(withYear && { year: 'numeric' }) }).format(minutesOf(moment) * 60_000);

export function inWords(when: When): string {
  switch (when.kind) {
    case 'days':
      return `${daysInWords(when.days)} at ${when.time}`;
    case 'hours':
      return `${daysInWords(when.days)}, every ${when.every === 1 ? 'hour' : `${when.every} hours`}${when.between ? ` from ${when.between.from} to ${when.between.to}` : ''}`;
    case 'month':
      return `Every month on day ${when.day}${when.day > 28 ? ', or the last day,' : ''} at ${when.time}`;
    case 'once':
      return `Once, on ${dateInWords(`${when.date}T00:00`, true)} at ${when.time}`;
  }
}
