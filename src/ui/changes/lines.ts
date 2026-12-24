// Which lines of a file changed.

export interface Row {
  kind: 'same' | 'added' | 'removed';
  /** The line in the text before and after, from 0. */
  before: number | null;
  after: number | null;
}

/** Rows that are drawn, or lines that stayed the same and are folded away. `to` is not included. */
export interface Block {
  isFold: boolean;
  from: number;
  to: number;
}

/** How many lines around a change are shown. */
const CONTEXT = 3;
/** So many rows are drawn at a time. */
const BLOCK = 100;
/** Beyond so many differences the exact answer takes too long, and nobody would read it line by line. */
const MOST_DIFFERENCES = 1500;

/** A line end at the end of the text does not begin another line. */
export const linesOf = (text: string | null) => (text ? text.replace(/\r?\n$/, '').split(/\r?\n/) : []);

/** The shortest way from one text to the other, after Myers. */
export function compare(before: string[], after: string[], most = MOST_DIFFERENCES): Row[] {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let endBefore = before.length;
  let endAfter = after.length;
  while (endBefore > start && endAfter > start && before[endBefore - 1] === after[endAfter - 1]) {
    endBefore--;
    endAfter--;
  }
  const rows: Row[] = [];
  const same = (from: number, to: number, shift: number) => {
    for (let at = from; at < to; at++) rows.push({ kind: 'same', before: at, after: at + shift });
  };
  same(0, start, 0);
  rows.push(...changed(before.slice(start, endBefore), after.slice(start, endAfter), start, most));
  same(endBefore, before.length, after.length - before.length);
  return rows;
}

function changed(before: string[], after: string[], shift: number, most: number): Row[] {
  const removed = (at: number): Row => ({ kind: 'removed', before: at + shift, after: null });
  const added = (at: number): Row => ({ kind: 'added', before: null, after: at + shift });
  const steps = before.length && after.length ? search(before, after, most) : null;
  if (!steps) return [...before.map((_, at) => removed(at)), ...after.map((_, at) => added(at))];

  // Back from the end, along the steps that were stored.
  const rows: Row[] = [];
  let x = before.length;
  let y = after.length;
  for (let d = steps.length - 1; d >= 0; d--) {
    const furthest = steps[d]!;
    const k = x - y;
    const isDown = k === -d || (k !== d && furthest[k - 1 + d + 1]! < furthest[k + 1 + d + 1]!);
    const fromK = isDown ? k + 1 : k - 1;
    const fromX = d === 0 ? 0 : furthest[fromK + d + 1]!;
    const fromY = d === 0 ? 0 : fromX - fromK;
    while (x > fromX && y > fromY) rows.push({ kind: 'same', before: --x + shift, after: --y + shift });
    if (d === 0) break;
    rows.push(isDown ? added(--y) : removed(--x));
  }
  return inOrder(rows.reverse());
}

/** For each number of differences: how far one gets on each diagonal with one less. Null when it takes too many. */
function search(before: string[], after: string[], most: number): Int32Array[] | null {
  const largest = Math.min(before.length + after.length, most);
  const steps: Int32Array[] = [];
  let furthest = new Int32Array(3);
  for (let d = 0; d <= largest; d++) {
    // The places of d - 1, with room for one more diagonal on both sides.
    steps.push(furthest);
    const next = new Int32Array(2 * d + 5);
    for (let k = -d; k <= d; k += 2) {
      const at = k + d + 1;
      let x = d === 0 ? 0 : k === -d || (k !== d && furthest[at - 1]! < furthest[at + 1]!) ? furthest[at + 1]! : furthest[at - 1]! + 1;
      let y = x - k;
      while (x < before.length && y < after.length && before[x] === after[y]) {
        x++;
        y++;
      }
      next[at + 1] = x;
      if (x >= before.length && y >= after.length) return steps;
    }
    furthest = next;
  }
  return null;
}

/** Within a change, first what went and then what came. */
function inOrder(rows: Row[]): Row[] {
  const sorted: Row[] = [];
  let added: Row[] = [];
  for (const row of rows) {
    if (row.kind === 'added') {
      added.push(row);
      continue;
    }
    if (row.kind === 'same') {
      sorted.push(...added);
      added = [];
    }
    sorted.push(row);
  }
  return [...sorted, ...added];
}

/** Cuts rows in blocks to draw. Lines far from a change are folded, except in the folds that were `opened`. */
export function blocksOf(rows: Row[], opened: ReadonlySet<number>): Block[] {
  const blocks: Block[] = [];
  const show = (from: number, to: number) => {
    for (let at = from; at < to; at += BLOCK) blocks.push({ isFold: false, from: at, to: Math.min(at + BLOCK, to) });
  };
  let shown = 0;
  let at = 0;
  while (at < rows.length) {
    if (rows[at]!.kind !== 'same') {
      at++;
      continue;
    }
    let end = at;
    while (end < rows.length && rows[end]!.kind === 'same') end++;
    const from = at === 0 ? 0 : at + CONTEXT;
    const to = end === rows.length ? end : end - CONTEXT;
    // A fold of one line takes as much room as the line.
    if (to - from > 1 && !opened.has(from)) {
      show(shown, from);
      blocks.push({ isFold: true, from, to });
      shown = to;
    }
    at = end;
  }
  show(shown, rows.length);
  return blocks;
}
