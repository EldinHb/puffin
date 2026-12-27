const at = (now: Date, days: number, hour: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, hour).getTime();

/** "Today, 14:00" or "Monday, 09:00", and with the date when that can be another Monday. */
export function timeBack(time: number, from = Date.now()): string {
  const then = new Date(time);
  const isFar = time - from > 6 * 24 * 60 * 60_000;
  const name = then.toDateString() === new Date(from).toDateString() ? 'Today' : then.toLocaleDateString('en-GB', { weekday: 'long', ...(isFar && { day: 'numeric', month: 'long' }) });
  return `${name}, ${then.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
}

/**
 * The times at which something can come back, the soonest first. One moment has one name: a summary at nine tomorrow is
 * "Tomorrow", and on a Sunday that is not "Next week" too.
 */
export function laterTimes(from: number, summary: { isOn: boolean; next: number } | null): { text: string; until: number }[] {
  const now = new Date(from);
  const tomorrow = at(now, 1, 9);
  const isToday = summary !== null && summary.next < at(now, 1, 0);
  const all = [
    { text: 'Tomorrow', until: tomorrow },
    { text: 'Next week', until: at(now, (8 - now.getDay()) % 7 || 7, 9) },
    ...(summary && (summary.isOn || isToday) ? [{ text: summary.isOn ? 'With the next summary' : 'Later today', until: summary.next }] : []),
  ];
  return all.filter(({ until }, index) => until > from && all.findIndex((one) => one.until === until) === index).sort((one, other) => one.until - other.until);
}
