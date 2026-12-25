/** How the characters of a file are kept. `Windows-1252` is what is left when a text is not UTF. */
type Encoding = 'UTF-8' | 'UTF-8 with BOM' | 'UTF-16 LE' | 'UTF-16 BE' | 'Windows-1252';

/** The characters of Windows-1252 from 0x80 to 0x9f. The empty places stay what they are. */
const EXTRA = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ';
const LINE_END = /\r\n|\n|\r/;

const strict = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/** Null for a file that is no text. */
export function decode(bytes: Buffer): { text: string; encoding: Encoding } | null {
  if (bytes[0] === 0xff && bytes[1] === 0xfe && bytes.length % 2 === 0) return { text: bytes.subarray(2).toString('utf16le'), encoding: 'UTF-16 LE' };
  if (bytes[0] === 0xfe && bytes[1] === 0xff && bytes.length % 2 === 0) return { text: Buffer.from(bytes.subarray(2)).swap16().toString('utf16le'), encoding: 'UTF-16 BE' };
  if (bytes.includes(0)) return null;
  try {
    if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return { text: strict.decode(bytes.subarray(3)), encoding: 'UTF-8 with BOM' };
    return { text: strict.decode(bytes), encoding: 'UTF-8' };
  } catch {
    return { text: bytes.toString('latin1').replace(/[\u0080-\u009f]/g, (one) => EXTRA[one.charCodeAt(0) - 0x80]!), encoding: 'Windows-1252' };
  }
}

/** The first character that this encoding does not have, or the bytes. */
export function encode(text: string, encoding: Encoding): Buffer | { misses: string } {
  if (encoding === 'UTF-8') return Buffer.from(text);
  if (encoding === 'UTF-8 with BOM') return Buffer.from(`\ufeff${text}`);
  if (encoding === 'UTF-16 LE') return Buffer.from(`\ufeff${text}`, 'utf16le');
  if (encoding === 'UTF-16 BE') return Buffer.from(`\ufeff${text}`, 'utf16le').swap16();
  const bytes: number[] = [];
  for (const one of text) {
    const code = one.codePointAt(0)!;
    const extra = EXTRA.indexOf(one);
    if (extra < 0 && (code > 0xff || (code >= 0x80 && code < 0xa0))) return { misses: one };
    bytes.push(extra < 0 ? code : 0x80 + extra);
  }
  return Buffer.from(bytes);
}

/** An editor has one kind of line end. */
export const withPlainEnds = (text: string) => text.replace(/\r\n?/g, '\n');

/** Lines that stayed keep the line end they had in `old`, and one in the place of another gets the end of that. New ones get the one that is there most. */
export function withEndsOf(old: string, text: string): string {
  const ends = old.match(new RegExp(LINE_END, 'g')) ?? [];
  const count = (end: string) => ends.filter((one) => one === end).length;
  const most = ['\n', '\r\n', '\r'].reduce((best, end) => (count(end) > count(best) ? end : best));
  if (count(most) === ends.length) return most === '\n' ? text : text.replaceAll('\n', most);
  const lines = text.split('\n');
  const were = linesBefore(old.split(LINE_END), lines);
  return lines.map((line, at) => (at === lines.length - 1 ? line : line + (ends[were[at]!] ?? most))).join('');
}

/** Of each line which one it was in `old`, or -1 when it is new. */
function linesBefore(old: string[], now: string[]): Int32Array {
  const found = new Int32Array(now.length).fill(-1);
  const waiting: [number, number, number, number][] = [[0, old.length, 0, now.length]];
  while (waiting.length) {
    let [from, to, first, last] = waiting.pop()!;
    while (from < to && first < last && old[from] === now[first]) found[first++] = from++;
    while (from < to && first < last && old[to - 1] === now[last - 1]) found[--last] = --to;
    if (from === to || first === last) continue;
    const same = (to - from) * (last - first) <= MOST_COMPARED ? longest(old, now, from, to, first, last) : once(old, now, from, to, first, last);
    if (!same.length) {
      for (let at = 0; at < Math.min(to - from, last - first); at++) found[first + at] = from + at;
      continue;
    }
    // Between two that are the same, the rest is looked at by itself.
    let [was, at] = [from, first];
    for (const [one, other] of [...same, [to, last] as const]) {
      waiting.push([was, one, at, other]);
      if (other < last) found[other] = one;
      [was, at] = [one + 1, other + 1];
    }
  }
  return found;
}
/** Pairs of lines. More than this takes too long. */
const MOST_COMPARED = 1_000_000;

/** The longest row of lines that are in both, in the same order. */
function longest(old: string[], now: string[], from: number, to: number, first: number, last: number): [number, number][] {
  const width = last - first + 1;
  const best = new Uint16Array((to - from + 1) * width);
  for (let one = to - from - 1; one >= 0; one--) for (let other = width - 2; other >= 0; other--) {
    const at = one * width + other;
    best[at] = old[from + one] === now[first + other] ? best[at + width + 1]! + 1 : Math.max(best[at + width]!, best[at + 1]!);
  }
  const same: [number, number][] = [];
  for (let one = 0, other = 0; one < to - from && other < width - 1; ) {
    const at = one * width + other;
    if (old[from + one] === now[first + other]) same.push([from + one++, first + other++]);
    else if (best[at + width]! >= best[at + 1]!) one++;
    else other++;
  }
  return same;
}

/** For more: lines that are in each of the two exactly once, as many as are in the same order. */
function once(old: string[], now: string[], from: number, to: number, first: number, last: number): [number, number][] {
  const places = (lines: string[], begin: number, end: number) => {
    const found = new Map<string, number>();
    for (let at = begin; at < end; at++) found.set(lines[at]!, found.has(lines[at]!) ? -1 : at);
    return found;
  };
  const [were, are] = [places(old, from, to), places(now, first, last)];
  const pairs = [...are].flatMap(([line, at]): [number, number][] => (at >= 0 && (were.get(line) ?? -1) >= 0 ? [[were.get(line)!, at]] : [])).sort((a, b) => a[1] - b[1]);
  // The longest row that goes up: of each length the one that ends lowest, and what came before each.
  const ends: number[] = [];
  const before = new Int32Array(pairs.length);
  pairs.forEach(([was], index) => {
    let [low, high] = [0, ends.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (pairs[ends[middle]!]![0] < was) low = middle + 1;
      else high = middle;
    }
    before[index] = low ? ends[low - 1]! : -1;
    ends[low] = index;
  });
  const same: [number, number][] = [];
  for (let at = ends.at(-1) ?? -1; at >= 0; at = before[at]!) same.push(pairs[at]!);
  return same.reverse();
}
