/** The hours at which a summary comes. */
const SUMMARIES = [9, 14];

const at = (now: Date, days: number, hour: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, hour).getTime();

/** "Today, 14:00" or "Monday, 09:00", and with the date when that can be another Monday. */
export function timeBack(time: number, from = Date.now()): string {
  const then = new Date(time);
  const isFar = time - from > 6 * 24 * 60 * 60_000;
  const name = then.toDateString() === new Date(from).toDateString() ? 'Today' : then.toLocaleDateString('en-GB', { weekday: 'long', ...(isFar && { day: 'numeric', month: 'long' }) });
  return `${name}, ${then.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
}

/** The times on the clock of here at which something can come back. */
export function laterTimes(from: number): { summary: number; tomorrow: number; week: number } {
  const now = new Date(from);
  const today = SUMMARIES.map((hour) => at(now, 0, hour)).find((time) => time > from);
  const toMonday = (8 - now.getDay()) % 7 || 7;
  return { summary: today ?? at(now, 1, SUMMARIES[0]!), tomorrow: at(now, 1, 9), week: at(now, toMonday, 9) };
}
