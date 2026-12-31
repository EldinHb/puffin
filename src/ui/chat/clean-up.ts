import { visible, type OldBranches, type Result } from '../../protocol/index.ts';
import { listed, plural } from '../lib/text.ts';

// What can go of the old branches of a repository, which of it is ticked, and what that says.

export type OldBranch = OldBranches['branches'][number];
export type Outcome = Result<'removeBranches'>['branches'][number];
export type Place = 'here' | 'there';
export const PLACES: readonly Place[] = ['here', 'there'];

/** What was on screen when the box was ticked. */
export interface Tick {
  commit: string;
  isIn: boolean;
  /** Of the remote, for a tick there. */
  address: string | null;
}
/** By `keyOf`. */
export type Ticks = Readonly<Record<string, Tick>>;

export const keyOf = (repositoryId: string, name: string, place: Place) => JSON.stringify([repositoryId, name, place]);
export const rowKey = (repositoryId: string, name: string) => JSON.stringify([repositoryId, name]);

export const canGo = (branch: OldBranch, place: Place) => branch[place] !== null && branch[place].stays === null;

/** The default branch has all of it, wherever it is. */
export const isAllIn = ({ here, there }: OldBranch) => (here?.isIn ?? true) && (there?.isIn ?? true);

const tickOf = (list: OldBranches, branch: OldBranch, place: Place): Tick => {
  const { commit, isIn } = branch[place]!;
  return { commit, isIn, address: place === 'there' ? (list.remote?.address ?? null) : null };
};

/** Ticks all that can go of these branches. */
export function withTicks(ticks: Ticks, list: OldBranches, branches: readonly OldBranch[]): Ticks {
  const added = branches.flatMap((branch) => PLACES.filter((place) => canGo(branch, place)).map((place) => [keyOf(list.repositoryId, branch.name, place), tickOf(list, branch, place)] as const));
  return { ...ticks, ...Object.fromEntries(added) };
}

export function toggled(ticks: Ticks, list: OldBranches, branch: OldBranch, place: Place): Ticks {
  const key = keyOf(list.repositoryId, branch.name, place);
  if (ticks[key]) return Object.fromEntries(Object.entries(ticks).filter(([one]) => one !== key));
  return canGo(branch, place) ? { ...ticks, [key]: tickOf(list, branch, place) } : ticks;
}

/** After the list was loaded again: a tick on something that changed goes away. `changed` names those branches. */
export function keepTicks(ticks: Ticks, list: OldBranches): { ticks: Ticks; changed: string[] } {
  const changed = new Set<string>();
  const kept = Object.entries(ticks).filter(([key, tick]) => {
    const [repositoryId, name, place] = JSON.parse(key) as [string, string, Place];
    if (repositoryId !== list.repositoryId) return true;
    const branch = list.branches.find((one) => one.name === name);
    const is = branch && canGo(branch, place) ? tickOf(list, branch, place) : null;
    const isSame = is !== null && is.commit === tick.commit && is.isIn === tick.isIn && is.address === tick.address;
    if (!isSame) changed.add(name);
    return isSame;
  });
  return { ticks: changed.size ? Object.fromEntries(kept) : ticks, changed: [...changed] };
}

export interface Chosen {
  repositoryId: string;
  remote: string;
  /** What `removeBranches` gets. */
  address: string | null;
  branches: { name: string; here: { commit: string; isIn: boolean } | null; there: { commit: string; isIn: boolean } | null }[];
}

/** What is ticked, in the order of the lists. Only repositories of which something is. */
export function chosenOf(lists: readonly OldBranches[], ticks: Ticks): Chosen[] {
  return lists.flatMap((list) => {
    const side = (name: string, place: Place) => {
      const tick = ticks[keyOf(list.repositoryId, name, place)];
      return tick ? { commit: tick.commit, isIn: tick.isIn } : null;
    };
    const branches = list.branches.map(({ name }) => ({ name, here: side(name, 'here'), there: side(name, 'there') })).filter(({ here, there }) => here || there);
    return branches.length ? [{ repositoryId: list.repositoryId, remote: list.remote?.name ?? 'the remote', address: list.remote?.address ?? null, branches }] : [];
  });
}

export const branchCount = (count: number, what = '') => `${count} ${what}${count === 1 ? 'branch' : 'branches'}`;

/** "3 here and 2 on origin". */
export function countWords(here: number, there: number, remote: string): string {
  return [here && `${here} here`, there && `${there} on ${remote}`].filter(Boolean).join(' and ');
}

/** The name of the remote, when all of these are on remotes of the same name. */
const oneRemote = (names: string[]) => (new Set(names).size === 1 ? visible(names[0]!) : 'the remotes');

export function removeWords(chosen: readonly Chosen[]): string {
  const all = chosen.flatMap((one) => one.branches.map((branch) => ({ ...branch, remote: one.remote })));
  const there = all.filter((one) => one.there);
  const words = countWords(all.filter((one) => one.here).length, there.length, oneRemote(there.map((one) => one.remote)));
  return words ? `Remove ${words}` : 'Remove branches';
}

/** Those of which something goes that the default branch does not have. */
export const notInMain = (branches: Chosen['branches']) => branches.filter(({ here, there }) => here?.isIn === false || there?.isIn === false).map(({ name }) => visible(name));

export const namesOf = (branches: Chosen['branches'], place: Place) => listed(branches.filter((one) => one[place]).map(({ name }) => visible(name)));

/** The list as it is after this, before it is loaded again. */
export function afterRemoval(list: OldBranches, outcomes: readonly Outcome[]): OldBranches {
  const branches = list.branches.flatMap((branch) => {
    const outcome = outcomes.find((one) => one.name === branch.name);
    if (!outcome) return [branch];
    const next = { ...branch, here: outcome.here === 'removed' ? null : branch.here, there: outcome.there === 'removed' ? null : branch.there };
    return next.here || next.there ? [next] : [];
  });
  return { ...list, branches };
}

export function doneWords(chosen: readonly Chosen[], outcomes: readonly (Outcome & { repositoryId: string })[]): string {
  const count = (place: Place) => outcomes.filter((one) => one[place] === 'removed').length;
  const remotes = chosen.filter((one) => outcomes.some((outcome) => outcome.repositoryId === one.repositoryId && outcome.there === 'removed')).map((one) => one.remote);
  const done = countWords(count('here'), count('there'), oneRemote(remotes));
  const failed = outcomes.filter((one) => one.problem).length;
  const why = failed && `${branchCount(failed)} did not go as asked. The list says why.`;
  return [done ? `Removed ${done}.` : 'Nothing was removed.', why].filter(Boolean).join(' ');
}

/** How much of it the default branch does not have. Null when it has all. */
export function ownWords(branch: OldBranch, trunk: string, remote: string): string | null {
  if (isAllIn(branch)) return null;
  const sides = PLACES.flatMap((place) => (branch[place] && !branch[place].isIn ? [{ place, own: branch[place].own }] : []));
  if (sides.some(({ own }) => own === null)) return `Has commits that ${trunk} does not have`;
  const commits = (own: number) => plural(own, 'commit');
  if (new Set(sides.map(({ own }) => own)).size === 1) return `${commits(sides[0]!.own!)} that ${trunk} does not have`;
  return `${sides.map(({ place, own }) => `${commits(own!)} ${place === 'here' ? 'here' : `on ${remote}`}`).join(' and ')} that ${trunk} does not have`;
}
