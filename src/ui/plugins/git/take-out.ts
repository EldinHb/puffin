type Range = readonly [start: number, end: number];

const WORD = /[\p{L}\p{N}]/u;

/**
 * The text without the address nearest to `near`, and where the selection is then. Who did not type since the paste finds the
 * text and the cursor as before it. Behind that place, the address leaves one space, so that it neither glues words together nor leaves a gap.
 */
export function takeOut(text: string, address: string, near: number, [start, end]: Range): { text: string; selection: Range } {
  let from = text.indexOf(address);
  for (let at = from; at >= 0; at = text.indexOf(address, at + 1)) if (Math.abs(at - near) < Math.abs(from - near)) from = at;
  if (from < 0) return { text, selection: [start, end] };
  let to = from + address.length;
  const isStillThere = start === end && start >= from && start <= to;
  const before = text.slice(0, from);
  let glue = '';
  if (!isStillThere) {
    if (/^\s/.test(text.slice(to)) && (!before || /\s$/.test(before))) to++;
    else if (WORD.test(before.slice(-1)) && WORD.test(text.charAt(to))) glue = ' ';
  }
  const moved = (at: number) => (at <= from ? at : from + glue.length + Math.max(0, at - to));
  return { text: before + glue + text.slice(to), selection: [moved(start), moved(end)] };
}
