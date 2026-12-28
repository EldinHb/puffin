import { visible, type BranchesOf, type ChatBranch } from '../protocol/index.ts';
import { commitAt, isAncestor, mergeCommits, treeOf } from './commits.ts';
import { git, orElse } from './git.ts';
import type { RemoteBranch } from './push.ts';

// How the branches of a repository are now, without asking a remote. One look at all of them is one command.

interface Head {
  commit: string;
  /** Where git says that it goes. */
  upstream: RemoteBranch | null;
  isOpen: boolean;
  /** The first line of its last commit, and when that was made. */
  title: string;
  at: number;
}

export interface Branches {
  heads: Map<string, Head>;
  /** As they were at the last fetch or push, by `origin/main`. */
  tracking: Map<string, string>;
  remotes: string[];
  /** The default branch, as far as it is known here. */
  trunk: string | null;
  /** What each remote called its default branch, as far as git wrote it down here. */
  trunks: Map<string, string>;
}

const HEADS = 'refs/heads/';
const LONGEST_TITLE = 200;
const REMOTES = 'refs/remotes/';
const FORMAT = ['refname', 'objectname', 'symref', 'HEAD', 'upstream:remotename', 'upstream:remoteref', 'committerdate:unix', 'contents:subject'].map((one) => `%(${one})`).join('%09'); // No branch has a tab in its name. The subject can, so it is last.

export async function branchesIn(repository: string): Promise<Branches> {
  const [lines, names] = await Promise.all([git(repository, ['for-each-ref', `--format=${FORMAT}`, HEADS, REMOTES]), git(repository, ['remote'])]);
  const remotes = names.split('\n').filter(Boolean);
  const heads = new Map<string, Head>();
  const tracking = new Map<string, string>();
  const trunks = new Map<string, string>();
  for (const line of lines.split('\n').filter(Boolean)) {
    const [ref = '', commit = '', symref = '', head, remote = '', remoteRef = '', at, ...subject] = line.split('\t');
    if (ref.startsWith(HEADS)) heads.set(ref.slice(HEADS.length), { commit, isOpen: head === '*', title: visible(subject.join(' ')).slice(0, LONGEST_TITLE), at: Number(at) * 1000, upstream: remotes.includes(remote) && remoteRef.startsWith(HEADS) ? { remote, branch: remoteRef.slice(HEADS.length) } : null });
    else if (symref) for (const one of remotes) {
      if (ref === `${REMOTES}${one}/HEAD` && symref.startsWith(`${REMOTES}${one}/`)) trunks.set(one, symref.slice(`${REMOTES}${one}/`.length));
    }
    else tracking.set(ref.slice(REMOTES.length), commit);
  }
  const first = inOrder(remotes).map((one) => trunks.get(one)).find(Boolean);
  const own = first ?? ['main', 'master'].find((name) => heads.has(name)) ?? (heads.size === 1 ? [...heads.keys()][0]! : null);
  return { heads, tracking, remotes, trunk: own, trunks };
}

const inOrder = (remotes: string[]) => [...remotes].sort((a, b) => Number(b === 'origin') - Number(a === 'origin'));

/** Where this branch is on a remote, as far as git knows here. */
export function placeOf({ heads, tracking, remotes }: Branches, name: string): RemoteBranch | null {
  const upstream = heads.get(name)?.upstream;
  if (upstream) return upstream;
  const remote = inOrder(remotes).find((one) => tracking.has(`${one}/${name}`));
  return remote === undefined ? null : { remote, branch: name };
}

/**
 * Whether `git pull` of the user on this default branch would bring in the same commits: their own branch follows it, under the same name, on a remote that
 * has it as its default branch. Only then what others put there is as trusted as after that pull. A guess, such as the only branch there is, does not count.
 */
export function isPulledByUser({ heads, trunk, trunks }: Branches, name: string): boolean {
  const upstream = heads.get(name)?.upstream;
  if (name !== trunk || upstream?.branch !== name) return false;
  const theirs = trunks.get(upstream.remote);
  return theirs === undefined ? ['main', 'master'].includes(name) : theirs === name;
}

export const trackingOf = (all: Branches, place: RemoteBranch | null) => (place && all.tracking.get(`${place.remote}/${place.branch}`)) ?? null;

/**
 * Whether the default branch has all of this branch, for one without a pull request. Only when git can tell: a branch without commits of its own is in there
 * too. So the first one that Accept made has to be in it still. After a squash or a rebase git does not know, and then this is false.
 */
export async function isMergedHere(repository: string, all: Branches, { name, first }: Pick<ChatBranch, 'name' | 'first'>): Promise<boolean> {
  const tip = all.heads.get(name)?.commit;
  if (!tip || !first || !all.trunk || all.trunk === name) return false;
  const trunks = new Set([all.heads.get(all.trunk)?.commit, ...all.remotes.map((remote) => all.tracking.get(`${remote}/${all.trunk}`))].filter((one) => one !== undefined));
  if (!(await isAncestor(repository, first, tip).catch(orElse(false)))) return false;
  for (const trunk of trunks) if (await isAncestor(repository, tip, trunk)) return true;
  return false;
}

/** Whether a commit has the work of this branch: its commits, or after a squash all that they change. False when nobody can tell. */
export async function hasWorkOf(repository: string, all: Branches, commit: string, name: string): Promise<boolean> {
  const tip = all.heads.get(name)?.commit ?? trackingOf(all, placeOf(all, name));
  if (!tip) return false;
  if (await isAncestor(repository, tip, commit)) return true;
  const merged = await mergeCommits(repository, commit, tip).catch(orElse(null));
  return merged !== null && !merged.sides.size && merged.tree === (await treeOf(repository, commit));
}

/** `there` is what the remote has, or had when somebody looked last. */
export async function stateOf(repository: string, here: string | null, there: string | null, known: string | null): Promise<BranchesOf['branches'][number]['state']> {
  if (!here) return 'gone';
  if (!there || there === here) return 'here';
  if (await commitAt(repository, there)) {
    if (await isAncestor(repository, there, here)) return 'ahead';
    return (await isAncestor(repository, here, there)) ? 'behind' : 'diverged';
  }
  // Somebody pushed commits that are not on this computer.
  const isIn = !known || known === here || (await isAncestor(repository, here, known).catch(orElse(false)));
  return isIn ? 'behind' : 'diverged';
}
