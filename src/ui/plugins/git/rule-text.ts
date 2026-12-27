import type { TopicValue } from '../../../plugin-api/index.ts';
import type { git, Kind, TriedPull } from '../../../plugins/git/contract.ts';

// How the page of the rules reads what the user writes, and what it calls things.

export const KIND_NAMES: Record<Kind, string> = { docs: 'Documentation', texts: 'Texts and translations', tests: 'Tests', styles: 'Styles', code: 'Code' };

export const ofKinds = (kinds: Kind[]) => (kinds.length ? `Only ${kinds.map((kind) => KIND_NAMES[kind].toLowerCase()).join(', ')}` : 'No kind of file, so nothing is approved');

/** What the rules did until now, in the words for whoever turns them on. */
export function inTrial({ counts: { all, would, agreed, missed }, hasNoChecks }: Pick<TopicValue<typeof git, 'trial'>, 'counts' | 'hasNoChecks'>): string {
  if (hasNoChecks) return 'This project has no checks, so nothing here is safe enough to approve by itself.';
  if (!all) return 'The trial has nothing to compare yet.';
  const saw = [agreed && `approved ${agreed} of those too`, missed && `did not agree with ${missed}`].filter(Boolean);
  return `In the trial these rules would have approved ${would} of ${all}. ${saw.length ? `You ${saw.join(', and ')}.` : 'You did not look at any of those yet.'}`;
}

/** A yes is also for what is there already. `today` of `perDay` went out in the day before it. */
export function startOf(count: number, { today = 0, rules: { perDay } }: { today?: number | undefined; rules: { perDay: number } }): string {
  if (!count) return 'None of those that are open now meets your rules, so it starts with the next one.';
  const rest = Math.max(0, perDay - today);
  return `This starts with the ${count} that ${count === 1 ? 'is' : 'are'} open now${count > rest ? `: ${rest || 'none'} of them at once, because not more than ${perDay} go out in a day` : ''}.`;
}
export const startOfMerges = (count: number) => (count ? `This can start at once, with the ${count} that ${count === 1 ? 'is' : 'are'} ready now.` : 'None of yours is ready to merge now.');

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

/** What the user made of a list that was `before` when they began, in the list as it is `now`. */
export const withTyped = (now: string[], before: string[], typed: string[]) => {
  const came = now.filter((one) => !before.includes(one) && !typed.includes(one));
  return [...came, ...typed];
};
