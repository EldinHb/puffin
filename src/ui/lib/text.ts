/** Joins the class names that apply. */
export const cx = (...names: (string | false | null | undefined)[]) => names.filter(Boolean).join(' ');

export const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** "one, two and three" */
export const listed = (words: string[]) => (words.length < 2 ? words.join() : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`);

/**
 * How many letters at the start of a name are the same in one of the others, up to a whole word. Zero
 * when that is so little that cutting it off gains nothing, or when nothing would be left.
 */
export function sharedStart(name: string, others: string[]): number {
  let most = 0;
  for (const other of others) {
    let at = 0;
    while (at < name.length && name[at] === other[at]) at++;
    if (at < name.length) most = Math.max(most, name.lastIndexOf(' ', at - 1) + 1);
  }
  return most >= 6 ? most : 0;
}

/** When the mode of a file changed (`chmod +x`). */
export const canRunText = (canRun: boolean) => (canRun ? 'Can now be run as a program' : 'Can no longer be run as a program');

/** "48 s", "2 min" or "1 h 5 min". */
export function duration(milliseconds: number): string {
  const seconds = Math.max(1, Math.round(milliseconds / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  return minutes % 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes / 60} h`;
}

/** "840", "12.4k" or "1.2M". */
export function shortNumber(count: number): string {
  const short = (value: number, unit: string) => `${value.toFixed(value < 100 ? 1 : 0).replace(/\.0$/, '')}${unit}`;
  if (count < 1000) return String(count);
  if (count < 999_500) return short(count / 1000, 'k');
  return short(count / 1_000_000, 'M');
}

/** "24 December", and with the year when it is another one. */
export const day = (time: number) =>
  new Date(time).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', ...(new Date(time).getFullYear() !== new Date().getFullYear() && { year: 'numeric' }) });

/** "Now", "5 min ago", "14:05" for today, and else the day. */
export function when(time: number): string {
  const minutes = Math.floor((Date.now() - time) / 60_000);
  if (minutes < 1) return 'Now';
  if (minutes < 60) return `${minutes} min ago`;
  if (new Date(time).toDateString() === new Date().toDateString()) return new Date(time).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  return day(time);
}

/** "Today, 14:12", "Yesterday, 16:40", and else the day. */
export function dayAndTime(time: number): string {
  const at = new Date(time);
  const before = new Date();
  const clock = at.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  if (at.toDateString() === before.toDateString()) return `Today, ${clock}`;
  before.setDate(before.getDate() - 1);
  return at.toDateString() === before.toDateString() ? `Yesterday, ${clock}` : day(time);
}

/** Something to come: "at 18:00" for today, "on Mon at 18:00" within a week, and else with the date. */
export function moment(time: number, weekday: 'short' | 'long' = 'short'): string {
  const at = new Date(time);
  const clock = at.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  if (at.toDateString() === new Date().toDateString()) return `at ${clock}`;
  const isSoon = Math.abs(time - Date.now()) < 6 * 24 * 60 * 60 * 1000;
  return `on ${isSoon ? at.toLocaleDateString('en-GB', { weekday }) : day(time)} at ${clock}`;
}

/** "Goes on at 21:22", or "Goes on Mon at 09:00". */
export const goesOnAt = (time: number, goes: string) => `${goes} on ${moment(time).replace(/^on /, '')}`;

export const dollars = (amount: number) => (amount > 0 && amount < 0.01 ? 'under $0.01' : `about $${amount.toFixed(2)}`);

/** Of a sum in which a price is missing. Rounded down, or it could say too much. Null when that leaves nothing to say. */
export const dollarsAtLeast = (amount: number) => {
  if (amount < 0.001) return null;
  const digits = amount < 0.01 ? 3 : 2;
  return `at least $${(Math.floor(amount * 10 ** digits) / 10 ** digits).toFixed(digits)}`;
};

/** What a terminal would show: without the codes for colours, and of a line that was written over only the last. */
export const plainOutput = (text: string) =>
  text
    // eslint-disable-next-line no-control-regex -- these codes begin with a control character
    .replace(/\u001B(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001B]*(?:\u0007|\u001B\\)?)/g, '')
    .replace(/\r+\n/g, '\n')
    .replace(/^.*\r(?=.)/gm, '');

/** Where Puffin keeps a file of the user: in the folder of a chat, in one of its own. A folder can have a space in its name, but none at its end: there another path begins. */
const OWN_FOLDER = /(?<![^\s"'“‘`(])(?:\/[^\n/"“”`]*[^\s/"“”`])*?\/[^\n/"“”`]*-files\/[^\s/"“”`]+\/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}(?:~[\w-]+)?\//g;

/** Agents name a file that the user added by its whole path. For the user its name says enough. */
export const withNames = (text: string) => text.replace(OWN_FOLDER, '');

/** Of a model. "Default (recommended)" leaves no room for what stands beside it. Its menu has the whole name. */
export const shortName = (name: string) => name.replace(/ \(.*\)$/, '');

/** Firefox has it from 125. Before that an emoji that is made of several counts as those. */
const LETTERS = 'Segmenter' in Intl ? new Intl.Segmenter() : null;
const lettersOf = (text: string) => (LETTERS ? Array.from(LETTERS.segment(text), ({ segment }) => segment) : [...text]);

/** How to get from one text to the other with a caret at its end: so many Backspaces, then this typed. An emoji is one letter, whatever it is made of. */
export function typedSince(before: string, now: string) {
  const old = lettersOf(before);
  const next = lettersOf(now);
  let same = 0;
  while (same < old.length && old[same] === next[same]) same++;
  return { replaces: old.length - same, text: next.slice(same).join('') };
}
