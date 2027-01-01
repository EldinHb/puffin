import { visible, type BranchesOf, type Chat, type ChatBranch } from '../../protocol/index.ts';
import { plural } from '../lib/text.ts';
import { theComputer } from '../lib/here.ts';

// The branches of a chat and what is said about them, the same at the message box, in the list of chats and in the panel.

export interface Pull {
  number: number;
  url: string;
  state: 'open' | 'merged' | 'closed' | 'unknown';
  seenAt?: number | undefined;
}

/** One branch in one repository. */
export interface BranchNow {
  repositoryId: string;
  name: string;
  /** The next message goes on with it. */
  isCurrent: boolean;
  base: string | null;
  last?: { title: string; at: number } | undefined;
  /** As far as it is known: the chat itself only knows that one is gone. */
  state: BranchesOf['branches'][number]['state'];
  isOpen: boolean;
  /** Known here to be on the remote. */
  isOnRemote: boolean;
  pull?: Pull | undefined;
  /** By the user, without a pull request. */
  isMerged?: boolean | undefined;
  toPush?: BranchesOf['branches'][number]['toPush'];
  /** In words, or null when there is none. */
  remote: 'GitHub' | 'the remote' | null;
  /** Current and merged, while another current one is not: a message then stays where it is. */
  isHeld?: boolean;
}

/** Accept gives a new branch the same name in every repository. */
export interface BranchRow {
  name: string;
  all: BranchNow[];
  isCurrent: boolean;
  /** Merged, closed or gone everywhere: nobody can go on with it. */
  isFinished: boolean;
}

export interface BranchesNow {
  rows: BranchRow[];
  /** All repositories stand on a branch that is not of this chat, such as main: then the next Accept starts something new. */
  separateFrom: string | null;
}

const pullOf = ({ number, url, seenAt, endedAt, wasMerged }: NonNullable<ChatBranch['pull']>): Pull => ({ number, url, seenAt, state: endedAt !== undefined ? (wasMerged ? 'merged' : 'closed') : seenAt === undefined ? 'unknown' : 'open' });

type Of = Pick<Chat, 'repositories'>;

/** What the chat itself says, and where the engine said more, that. `isOnGitHub` is undefined for a repository of which that is not known yet. */
export function branchesNow({ repositories }: Of, places: BranchesOf[] | null | undefined, isOnGitHub: (repositoryId: string) => boolean | undefined = () => undefined): BranchesNow {
  const all = repositories.flatMap(({ repositoryId, worktree, branches = [] }) => {
    if (!worktree) return [];
    const place = places?.find((one) => one.repositoryId === repositoryId);
    const more = new Map(place?.branches.map((one) => [one.name, one]));
    const remote = place && !place.hasRemote ? null : isOnGitHub(repositoryId) === false ? 'the remote' : 'GitHub';
    // The newest first, as the engine has them.
    return branches.toReversed().map((one): BranchNow => {
      const now = more.get(one.name);
      return {
        repositoryId,
        name: one.name,
        isCurrent: worktree.target === one.name,
        base: one.base,
        last: now?.last ?? one.last,
        state: now?.state ?? (one.isGone ? 'gone' : 'here'),
        isOpen: now?.isOpen ?? false,
        isOnRemote: now?.isOnRemote ?? false,
        pull: now?.pull ?? (one.pull && pullOf(one.pull)),
        isMerged: now ? now.isMerged : one.isMerged,
        toPush: now?.toPush,
        remote,
      };
    });
  });
  // A new branch starts only once every branch that the chat goes on with is merged.
  const isHeld = all.some((one) => one.isCurrent && !hasMerged(one));
  for (const one of all) if (isHeld && one.isCurrent && hasMerged(one)) one.isHeld = true;
  const names = [...new Set(all.map(({ name }) => name))];
  const rows = names.map((name): BranchRow => {
    const own = all.filter((one) => one.name === name);
    return { name, all: own, isCurrent: own.some(({ isCurrent }) => isCurrent), isFinished: own.every(isFinished) };
  });
  rows.sort((a, b) => Number(b.isCurrent) - Number(a.isCurrent));
  const isSeparate = rows.length > 0 && !rows.some(({ isCurrent }) => isCurrent);
  const targets = repositories.flatMap(({ worktree }) => (worktree?.target ? [worktree.target] : []));
  return { rows, separateFrom: isSeparate ? visible(targets[0] ?? 'the default branch') : null };
}

/** With a pull request, or by the user themselves. */
export const hasMerged = ({ pull, isMerged }: Pick<BranchNow, 'pull' | 'isMerged'>) => pull?.state === 'merged' || isMerged === true;

export const isFinished = (branch: BranchNow) => hasMerged(branch) || branch.pull?.state === 'closed' || branch.state === 'gone';

/** Something stands in the way of the next Accept, or of a push. */
export const isTrouble = (branch: BranchNow) =>
  (!isFinished(branch) && (branch.state === 'behind' || branch.state === 'diverged')) || (branch.isCurrent && branch.state === 'gone' && !hasMerged(branch));

/** The next message would go on with it, and nothing more can go into it. That is so in every chat whose work is done, so only the places where the next message is chosen warn about it. */
export const isOver = (branch: BranchNow) => branch.isCurrent && isFinished(branch);

const upper = (text: string) => text[0]!.toUpperCase() + text.slice(1);

/** The one thing that is most worth knowing about it. Null when that is only its open pull request, or nothing. */
export function mostAbout(branch: BranchNow): string | null {
  const { isCurrent, pull, state, toPush, remote } = branch;
  if (hasMerged(branch)) return !isCurrent ? 'Merged, so nothing more goes into it' : branch.isHeld ? 'Merged. The chat stays on it while other work of it is not merged' : 'Merged. A new message starts a new branch';
  if (state === 'gone') return `Not on ${theComputer()} any more`;
  if (pull?.state === 'closed') return isCurrent ? 'Closed. Start something separate, or open it again on GitHub' : 'Closed, so nothing more goes into it';
  if (state === 'behind') return `${upper(remote ?? 'the remote')} has newer commits`;
  if (state === 'diverged') return `Has other commits here than on ${remote ?? 'the remote'}`;
  if (toPush) return `${plural(toPush.count, 'commit')} not pushed yet`;
  return !pull && remote === 'GitHub' ? 'No pull request yet' : null;
}

/** For a card, where there is room. */
export function saidInFull(branch: BranchNow): string | null {
  const { pull, state } = branch;
  if (state === 'gone' && pull?.state === 'closed' && !branch.isMerged) return `Not on ${theComputer()} any more. Pull request ${pull.number} is closed`;
  return mostAbout(branch) ?? (pull ? (pull.state === 'unknown' ? `Pull request ${pull.number}` : `Pull request ${pull.number} is ${pull.state}`) : null);
}

/** Where there is little room: "#44 open", "2 open" or "all merged". */
export function pullsShort(pulls: (Pull | undefined)[]): string {
  const known = pulls.filter((one) => one !== undefined);
  const [first] = known;
  if (!first) return '';
  if (known.length === 1) return `#${first.number}${first.state === 'unknown' ? '' : ` ${first.state}`}`;
  const open = known.filter(({ state }) => state === 'open');
  if (open.length === 1) return `#${open[0]!.number} open`;
  if (open.length) return `${open.length} open`;
  return known.every(({ state }) => state === 'merged') ? 'all merged' : '';
}

/** For a chat in the list: of its pull requests, and without one whether the user merged all themselves. */
export function endsShort(rows: BranchRow[]): string {
  const all = rows.flatMap((row) => row.all);
  return pullsShort(all.map(({ pull }) => pull)) || (all.length > 0 && all.every(hasMerged) ? (rows.length > 1 ? 'all merged' : 'merged') : '');
}

/** Of the branches in one row, the one that needs a look first. */
export const mainOf = ({ all }: BranchRow) => all.find(isTrouble) ?? all.find(isOver) ?? all.find(({ toPush }) => toPush) ?? all.find((one) => !isFinished(one)) ?? all[0]!;

/** Those that the user can go on with, and the one that they are on. */
export const usable = (rows: BranchRow[]) => rows.filter(({ isFinished, isCurrent }) => !isFinished || isCurrent);

const MOST_SHOWN = 4;

/** What unfolds under a chat in the list. The rest is one row: finished ones come last, and a single one of those stays. */
export function shownInList(rows: BranchRow[]): { shown: BranchRow[]; more: number; isAllFinished: boolean } {
  const first = usable(rows);
  const finished = rows.length - first.length;
  if (first.length <= MOST_SHOWN && finished <= 1) return { shown: [...first, ...rows.filter((one) => !first.includes(one))], more: 0, isAllFinished: false };
  const shown = first.slice(0, MOST_SHOWN);
  return { shown, more: rows.length - shown.length, isAllFinished: shown.length === first.length };
}
