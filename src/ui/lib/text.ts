/** Joins the class names that apply. */
export const cx = (...names: (string | false | null | undefined)[]) => names.filter(Boolean).join(' ');

export const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** "one, two and three" */
export const listed = (words: string[]) => words.join(', ').replace(/, ([^,]*)$/, ' and $1');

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

export const dollars = (amount: number) => (amount > 0 && amount < 0.01 ? 'under $0.01' : `about $${amount.toFixed(2)}`);

/** Of a sum in which a price is missing. Rounded down, or it could say too much. */
export const dollarsAtLeast = (amount: number) => {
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
