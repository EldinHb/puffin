import { expect, test } from 'vitest';
import { blocksOf, compare, linesOf, type Row } from '../../src/ui/changes/lines.ts';

const show = (rows: Row[], before: string[], after: string[]) =>
  rows.map(({ kind, before: old, after: now }) => (kind === 'same' ? ` ${after[now!]}` : kind === 'added' ? `+${after[now!]}` : `-${before[old!]}`));

const between = (one: string, other: string) => show(compare([...one], [...other]), [...one], [...other]).join('');

test('says which lines went and came, what went first', () => {
  expect(between('abc', 'abc')).toBe(' a b c');
  expect(between('abc', 'axc')).toBe(' a-b+x c');
  expect(between('abc', '')).toBe('-a-b-c');
  expect(between('', 'ab')).toBe('+a+b');
  expect(between('abcd', 'xycd')).toBe('-a-b+x+y c d');
  expect(between('abab', 'baba')).toHaveLength(10); // One goes and one comes.
});

test('many random texts: both can be read back from the rows, with as few differences as there can be', () => {
  let seed = 7;
  const random = (below: number) => (seed = (seed * 48271) % 2147483647) % below;
  for (let round = 0; round < 1500; round++) {
    const make = () => Array.from({ length: random(14) }, () => 'abcd'[random(4)]!);
    const [before, after] = [make(), make()];
    const rows = compare(before, after);
    expect(rows.flatMap(({ before: at }) => (at === null ? [] : at))).toEqual(before.map((_, at) => at));
    expect(rows.flatMap(({ after: at }) => (at === null ? [] : at))).toEqual(after.map((_, at) => at));
    for (const row of rows) if (row.kind === 'same') expect(before[row.before!]).toBe(after[row.after!]);
    const common = before.reduce<number[][]>(
      (table, line, x) => [...table, after.reduce<number[]>((row, other, y) => [...row, line === other ? table[x]![y]! + 1 : Math.max(table[x]![y + 1]!, row[y]!)], [0])],
      [Array<number>(after.length + 1).fill(0)],
    );
    expect(rows.filter(({ kind }) => kind === 'same')).toHaveLength(common[before.length]![after.length]!);
  }
});

test('a large file is quick, also when nearly everything changed', () => {
  const lines = Array.from({ length: 50_000 }, (_, at) => `line ${at}`);
  const few = lines.map((line, at) => (at % 500 === 250 ? 'changed' : line));
  const all = lines.map((line) => `${line}!`);
  const start = performance.now();
  expect(compare(lines, few).filter(({ kind }) => kind === 'added')).toHaveLength(100);
  expect(compare(lines, all)).toHaveLength(100_000);
  expect(performance.now() - start).toBeLessThan(1500);
});

test('a line end at the end is not a line', () => {
  expect(linesOf('a\nb\n')).toEqual(['a', 'b']);
  expect(linesOf('a\r\nb')).toEqual(['a', 'b']);
  expect(linesOf('a\n\n')).toEqual(['a', '']);
  expect(linesOf(null)).toEqual([]);
});

test('lines far from a change are folded until they are asked for', () => {
  const before = Array.from({ length: 30 }, (_, at) => String(at));
  const after = before.with(10, 'x').with(20, 'y');
  const rows = compare(before, after);
  const folds = blocksOf(rows, new Set()).filter(({ isFold }) => isFold);
  expect(folds).toEqual([{ isFold: true, from: 0, to: 7 }, { isFold: true, from: 15, to: 18 }, { isFold: true, from: 26, to: 32 }]);
  const opened = blocksOf(rows, new Set([15]));
  expect(opened.filter(({ isFold }) => isFold)).toHaveLength(2);
  // Together they are all rows, each once.
  expect(opened.flatMap(({ from, to }) => rows.slice(from, to))).toEqual(rows);
  expect(blocksOf(compare([], before.concat(before, before, before)), new Set()).map(({ to }) => to)).toEqual([100, 120]);
});
