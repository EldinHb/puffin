/** Joins the class names that apply. */
export const cx = (...names: (string | false | null | undefined)[]) => names.filter(Boolean).join(' ');

export const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** "one, two and three" */
export const listed = (words: string[]) => (words.length < 2 ? words.join() : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`);

/**
 * How many letters at the start of a name are the same in one of the others, up to a whole word. Zero
 * when that is too little to matter, or when nothing would be left.
 */
export function sharedStart(name: string, others: string[]): number {
  let most = 0;
  for (const other of others) {
    let at = 0;
    while (at < name.length && name[at] === other[at]) at++;
    if (at < name.length) most = Math.max(most, name.lastIndexOf(' ', at - 1) + 1);
  }
  return most >= 4 ? most : 0;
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

/** "24 kB" or "1.9 GB", counted as the Finder does. */
export function size(bytes: number): string {
  if (bytes < 1000) return plural(bytes, 'byte');
  const units = ['kB', 'MB', 'GB', 'TB'];
  let value = bytes / 1000;
  let unit = 0;
  for (; value >= 999.5 && unit < units.length - 1; unit++) value /= 1000;
  return `${value.toFixed(value < 10 && unit > 0 ? 1 : 0).replace(/\.0$/, '')} ${units[unit]}`;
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

/** Something to come: "at 18:00" for today, "on Mon at 18:00" within a week, and else with the date. */
export function moment(time: number): string {
  const at = new Date(time);
  const clock = at.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  if (at.toDateString() === new Date().toDateString()) return `at ${clock}`;
  const isSoon = time - Date.now() < 6 * 24 * 60 * 60 * 1000;
  return `on ${isSoon ? at.toLocaleDateString('en-GB', { weekday: 'short' }) : day(time)} at ${clock}`;
}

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

/** A text for an agent names a file by its whole path. For the user the name says enough. */
export const withNames = (text: string, files: { id: string; name: string }[] = []) =>
  files.reduce((now, { id, name }) => {
    const end = `/${id}/${name}`.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // A folder can have a space in its name, but none at its end: there another path begins.
    return now.replace(new RegExp(`(?<![^\\s"'“‘\`(])(?:/[^\\n/"“”\`]*[^\\s/"“”\`])+?${end}`, 'g'), () => name);
  }, text);
