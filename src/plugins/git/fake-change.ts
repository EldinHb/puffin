import { existsSync, readFileSync } from 'node:fs';
import type { ReviewItem } from '../../protocol/index.ts';
import { NOT_WHOLE, type DiffLine, type WholeChange } from './contract.ts';

/** While a file with this name is in the data folder, no change of someone else can be shown whole. It can have the reason in it, such as "moved". */
const PART = 'github-not-whole';

const line = (kind: DiffLine['kind'], old: number | null, now: number | null, text: string): DiffLine => ({ kind, old, new: now, text });

/** The two lines that the played review speaks of, and a file that is new. */
export function fakeChange(item: ReviewItem): WholeChange {
  const commit = item.commit ?? null;
  if (existsSync(PART)) {
    const why = readFileSync(PART, 'utf8').trim();
    return { commit, files: null, not: why in NOT_WHOLE ? (why as keyof typeof NOT_WHOLE) : 'too-long' };
  }
  return {
    commit, not: null,
    files: [
      { path: 'src/forecast.ts', change: 'changed', hunks: [
        [line('same', 13, 13, '  const parts = split(forecast);'), line('removed', 14, null, '  await Promise.all(parts.map(read));'), line('added', null, 14, '  for (const part of parts) await read(part);'), line('same', 15, 15, '  return join(parts);')],
        [line('same', 30, 30, 'export function warmest(parts: Part[]) {'), line('removed', 31, null, '  if (!parts.length) return [];'), line('same', 32, 31, '  return parts.toSorted(byWarmth);')],
      ] },
      { path: 'docs/forecast.md', change: 'added', hunks: [[line('added', null, 1, '# The forecast'), { ...line('added', null, 2, 'It reads one part after the other.'), hasNoEnd: true }]] },
    ],
  };
}
