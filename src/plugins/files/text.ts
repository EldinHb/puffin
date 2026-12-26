import { setImmediate as others } from 'node:timers/promises';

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

/**
 * Lines that stayed keep the line end they had in `old`, and one in the place of another gets the end of that.
 * New ones get the one that is there most. Null when that takes too long to find out.
 */
export async function withEndsOf(old: string, text: string): Promise<string | null> {
  const ends = old.match(new RegExp(LINE_END, 'g')) ?? [];
  const counts = new Map([['\n', 0], ['\r\n', 0], ['\r', 0]]);
  for (const end of ends) counts.set(end, counts.get(end)! + 1);
  const [most, count] = [...counts].reduce((best, one) => (one[1] > best[1] ? one : best));
  if (count === ends.length) return most === '\n' ? text : text.replaceAll('\n', most);
  const turns = new Turns();
  await turns.next();
  const [were, lines] = [old.split(LINE_END), text.split('\n')];
  const places = await linesBefore(were, lines, turns);
  await turns.next();
  if (!places) return null;
  let last = '';
  return lines.map((line, at) => {
    if (at === lines.length - 1) return line;
    const end = ends[places[at]!] ?? most;
    // Right after a lone \r an empty line with \n would be no line, but the other half of one \r\n.
    last = last === '\r' && line === '' ? '\r' : end;
    return line + last;
  }).join('');
}

/** So that a long search holds up nobody: everything else in the engine gets its turn in between. */
class Turns {
  /** Of all searches together. */
  steps = 0;
  private began = performance.now();
  isOver = () => performance.now() - this.began > 20;
  async next() {
    await others();
    this.began = performance.now();
  }
}

/** Lines after which others get a turn. */
const MANY = 100_000;

/** Of each line which one it was in `old`, or -1 when it is new. */
async function linesBefore(old: string[], now: string[], turns: Turns): Promise<Int32Array | null> {
  const found = new Int32Array(now.length).fill(-1);
  let [first, to, last] = [0, old.length, now.length];
  while (first < to && first < last && old[first] === now[first]) found[first] = first++;
  while (first < to && first < last && old[to - 1] === now[last - 1]) found[--last] = --to;

  // A line that only one of the two has is in no pair. Without those a large change is mostly a small one.
  const names = new Map<string, number>();
  for (let at = first; at < to; at++) {
    if (at % MANY === 0) await turns.next();
    if (!names.has(old[at]!)) names.set(old[at]!, names.size);
  }
  const inBoth = new Uint8Array(names.size);
  const are: number[] = [];
  for (let at = first; at < last; at++) {
    if (at % MANY === 0) await turns.next();
    const name = names.get(now[at]!);
    if (name === undefined) continue;
    inBoth[name] = 1;
    are.push(at);
  }
  await turns.next();
  const were: number[] = [];
  for (let at = first; at < to; at++) {
    if (at % MANY === 0) await turns.next();
    if (inBoth[names.get(old[at]!)!]) were.push(at);
  }
  const namesOf = (lines: string[], places: number[]) => Int32Array.from(places, (at) => names.get(lines[at]!)!);
  const same = await bestRow(namesOf(old, were), namesOf(now, are), turns);
  if (!same) return null;

  // Between two that stayed, the others are in the place of each other, in turn.
  let [was, at] = [first, first];
  for (const [one, other] of [...same.map(([one, other]) => [were[one]!, are[other]!] as const), [to, last] as const]) {
    while (was < one && at < other) found[at++] = was++;
    if (other < last) found[other] = one;
    [was, at] = [one + 1, other + 1];
  }
  return found;
}

/** Steps of each search below. This many take a fraction of a second. */
const MOST_STEPS = 10_000_000;
const MOST_IN_ALL = 3 * MOST_STEPS;
/** More lines than this take too long to look for pieces in. Then a row in few pieces is good enough. */
const MOST_LINES = 1_000_000;
const FEW = 10;
type Pair = readonly [number, number];

/**
 * With rows that are there many times, such as in a CSV, a block that went leaves many rows of the same
 * length, most of them in small pieces. The user made few changes, so fewer pieces are better.
 */
async function bestRow(one: Int32Array, other: Int32Array, turns: Turns): Promise<Pair[] | null> {
  const row = await longest(one, other, turns);
  // How many pairs, less the pieces that they are in.
  const valueOf = (pairs: Pair[]) => pairs.filter(([a, b], at) => pairs[at - 1]?.[0] === a - 1 && pairs[at - 1]![1] === b - 1).length;
  if (row && valueOf(row) >= row.length - 1) return row;
  const inPieces = one.length + other.length > MOST_LINES ? null : await byLongestPiece(one, other, turns);
  if (!row || (inPieces && valueOf(inPieces) > valueOf(row))) return inPieces;
  return inPieces || valueOf(row) >= row.length - FEW ? row : null;
}

/** The longest piece that is in both comes first, and then the same before it and after it. */
async function byLongestPiece(one: Int32Array, other: Int32Array, turns: Turns): Promise<Pair[] | null> {
  // Each place by its next eight lines, which are there much less often than one line.
  const LINES = 8;
  let names = [one, other];
  for (let lines = 1; lines < LINES; lines *= 2) {
    await turns.next();
    const known = new Map<number, number>();
    names = names.map((all) => Int32Array.from({ length: Math.max(0, all.length - lines) }, (_, at) => {
      const key = all[at]! * 0x4000000 + all[at + lines]!;
      if (!known.has(key)) known.set(key, known.size);
      return known.get(key)!;
    }));
  }
  await turns.next();
  const places = new Map<number, number[]>();
  names[1]!.forEach((name, at) => (places.get(name) ?? places.set(name, []).get(name)!).push(at));

  // Of each diagonal how long the piece is that ended there last, and where.
  const size = new Int32Array(one.length + other.length + 1);
  const end = new Int32Array(size.length).fill(-2);
  let steps = 0;
  const pairs: Pair[] = [];
  const waiting: [number, number, number, number][] = [[0, one.length, 0, other.length]];
  while (waiting.length) {
    const [from, to, first, last] = waiting.pop()!;
    let best = { size: 0, a: 0, b: 0 };
    for (let a = from; a <= to - LINES; a++) {
      if (turns.isOver()) await turns.next();
      for (const b of places.get(names[0]![a]!) ?? []) {
        if (++steps > MOST_STEPS) return null;
        if (b < first || b > last - LINES) continue;
        const diagonal = b - a + one.length;
        size[diagonal] = end[diagonal] === a - 1 ? size[diagonal]! + 1 : 1;
        end[diagonal] = a;
        const inside = Math.min(size[diagonal], a - from + 1, b - first + 1);
        if (inside > best.size) best = { size: inside, a, b };
      }
    }
    if (!best.size) {
      const row = await longest(one.subarray(from, to), other.subarray(first, last), turns);
      if (!row) return null;
      for (const [a, b] of row) pairs.push([from + a, first + b]);
      continue;
    }
    const [a, b] = [best.a - best.size + 1, best.b - best.size + 1];
    const length = best.size + LINES - 1;
    for (let at = 0; at < length; at++) pairs.push([a + at, b + at]);
    waiting.push([from, a, first, b], [a + length, to, b + length, last]);
  }
  return pairs.sort((x, y) => x[0] - y[0]);
}

/**
 * The longest row of lines that are in both, in the same order. As in "An O(NP) Sequence Comparison
 * Algorithm" of Wu, Manber, Myers and Miller: fast as long as few lines went from the shorter of the two.
 */
async function longest(one: Int32Array, other: Int32Array, turns: Turns): Promise<Pair[] | null> {
  const isTurned = one.length > other.length;
  const [short, long] = isTurned ? [other, one] : [one, other];
  const [zero, delta] = [short.length + 1, long.length - short.length];
  // Of each diagonal how far it is in `long`, and the last row of the same lines on the way there.
  const far = new Int32Array(short.length + long.length + 3).fill(-1);
  const lastRow = new Int32Array(far.length).fill(-1);
  const rows: { x: number[]; y: number[]; size: number[]; before: number[] } = { x: [], y: [], size: [], before: [] };
  let steps = 0;
  const go = (diagonal: number) => {
    const at = diagonal + zero;
    const isAdded = far[at - 1]! + 1 > far[at + 1]!;
    const from = isAdded ? far[at - 1]! + 1 : far[at + 1]!;
    let row = lastRow[isAdded ? at - 1 : at + 1]!;
    let y = from;
    while (y < long.length && y - diagonal < short.length && short[y - diagonal] === long[y]) y++;
    if (y > from) {
      rows.y.push(from);
      rows.size.push(y - from);
      rows.before.push(row);
      row = rows.x.push(from - diagonal) - 1;
    }
    far[at] = y;
    lastRow[at] = row;
    steps += y - from + 1;
  };
  for (let gone = 0; far[delta + zero] !== long.length; gone++) {
    for (let diagonal = -gone; diagonal < delta && steps < MOST_STEPS; diagonal++) go(diagonal);
    for (let diagonal = delta + gone; diagonal >= delta && steps < MOST_STEPS; diagonal--) go(diagonal);
    if (steps >= MOST_STEPS) return null;
    if (turns.isOver()) await turns.next();
  }
  if ((turns.steps += steps) > MOST_IN_ALL) return null;
  const same: Pair[] = [];
  for (let row = lastRow[delta + zero]!; row >= 0; row = rows.before[row]!) {
    for (let step = rows.size[row]! - 1; step >= 0; step--) {
      const [x, y] = [rows.x[row]! + step, rows.y[row]! + step];
      same.push(isTurned ? [y, x] : [x, y]);
    }
  }
  return same.reverse();
}
