import type { Kind, TriedPull } from '../../../plugins/git/contract.ts';

// How the page of the rules reads what the user writes, and what it calls things.

export const KIND_NAMES: Record<Kind, string> = { docs: 'Documentation', texts: 'Texts and translations', tests: 'Tests', styles: 'Styles', code: 'Code' };

/** The whole numbers between these that somebody wrote, or null. */
export function numberIn(text: string, least: number, most: number): number | null {
  const number = /^\s*\d+\s*$/.test(text) ? Number(text) : NaN;
  return number >= least && number <= most ? number : null;
}

export const pathsIn = (text: string) => [...new Set(text.split(/[,\n]/).map((path) => path.trim()).filter(Boolean))];

/** "docs/setup/" of `docs/setup/**`. */
export const folderOf = (path: string) => path.replace(/\*\*$/, '');

const DAY = 24 * 60 * 60_000;
/** For "of 14 in 9 days". */
export const daysSince = (since: number, now: number) => Math.max(1, Math.ceil((now - since) / DAY));

export const inTwo = (pulls: TriedPull[]) => ({ would: pulls.filter(({ is }) => is !== 'stopped'), came: pulls.filter(({ is }) => is === 'stopped') });
