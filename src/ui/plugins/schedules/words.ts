import type { Moment, Schedule } from '../../../plugins/schedules/contract.ts';
import { day, moment } from '../../lib/text.ts';

// Times of schedules in words. They are on the clock on the wall, so they are read as the time of here.

const timeOf = (at: Moment) => Date.parse(at);

/** "at 18:00", "on Mon at 18:00" or with the date. */
export const atMoment = (at: Moment) => moment(timeOf(at));

const DAY = 24 * 60 * 60_000;

/** For a list: "18:00" for today, "Mon 18:00" within a week, and else the day. */
export function shortMoment(at: Moment, now = Date.now()): string {
  const time = timeOf(at);
  if (new Date(time).toDateString() === new Date(now).toDateString()) return at.slice(11);
  return time > now && time - now < 6 * DAY ? `${new Date(time).toLocaleDateString('en-GB', { weekday: 'short' })} ${at.slice(11)}` : day(time);
}

export const nameOf = ({ name, text }: Pick<Schedule, 'name' | 'text'>) => name.trim() || text.trim().split('\n')[0]!.slice(0, 60) || 'New schedule';

/** Longer than a start can take by itself. */
const LATE = 2 * 60_000;

/** Which time a run was for, when that does not speak for itself. */
export function meantFor(at: Moment | null, startedAt: number): string | null {
  if (at === null) return 'Started by you';
  const time = timeOf(at);
  if (Math.abs(startedAt - time) < LATE) return null;
  return `Meant for ${new Date(time).toDateString() === new Date(startedAt).toDateString() ? '' : `${day(time)} at `}${at.slice(11)}`;
}
