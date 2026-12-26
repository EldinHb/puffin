import { lstat, readFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Host } from '../../plugin-api/index.ts';
import { ProblemError } from '../../protocol/index.ts';
import { statusOf, type Changed } from '../status.ts';
import type { Commit, GitFile, GitState } from './contract.ts';

export const MOST_COMMITS = 30;

export type Git = (...args: string[]) => Promise<string>;
/** Reads something, or null when git says no. Without the line end. */
export const ask = (git: Git, ...args: string[]) => git(...args).then((text) => text.trim(), () => null);

/** Where the branch that is open pulls from. */
export async function upstreamOf(git: Git, branch: string): Promise<{ name: string; remote: string; ref: string; tracking: string; commit: string } | null> {
  const about = (await ask(git, 'for-each-ref', '--format=%(upstream:short)%00%(upstream:remotename)%00%(upstream:remoteref)%00%(upstream)', `refs/heads/${branch}`))?.split('\0');
  const [name, remote, ref, tracking] = about ?? [];
  if (!name || !tracking) return null;
  const commit = await ask(git, 'rev-parse', '--verify', '--quiet', `${tracking}^{commit}`);
  return commit ? { name, remote: remote!, ref: ref!, tracking, commit } : null;
}

export async function commitsIn(git: Git, range: string[], most = MOST_COMMITS): Promise<Commit[]> {
  const text = await git('log', `--max-count=${most}`, '--no-show-signature', '--format=%H%x00%s%x00%an%x00%ct', ...range, '--');
  return text.split('\n').filter(Boolean).map((line) => {
    const [id, title, author, at] = line.split('\0');
    return { id: id!, title: title!, author: author!, at: Number(at) * 1000 };
  });
}

const PAGE = 100;

/** One page of all commits. `next` names the commit that the first page began with, and how many came before. */
export async function logOf(git: Git, branch: string | undefined, after: string | null): Promise<{ commits: Commit[]; next: string | null }> {
  const [, first, before = '0'] = /^([0-9a-f]{40,64}) (\d{1,9})$/.exec(after ?? '') ?? [];
  if (after !== null && !first) throw new ProblemError('invalid', 'This is not a place in the list of commits.', 'Start again at the newest commit.');
  const commitOf = (name: string) => ask(git, 'rev-parse', '--verify', '--quiet', `${name}^{commit}`);
  const start = first ? await commitOf(first) : branch === undefined ? await commitOf('HEAD') : ((await commitOf(`refs/heads/${branch}`)) ?? (await commitOf(`refs/remotes/${branch}`)));
  if (!start && first) throw new ProblemError('not-found', 'These commits are not here any more: the branch was written again.', 'Start again at the newest commit.');
  if (!start && branch !== undefined) throw new ProblemError('not-found', `There is no branch ${branch} here any more.`);
  if (!start) return { commits: [], next: null };
  const commits = await commitsIn(git, [`--skip=${before}`, start], PAGE + 1);
  return { commits: commits.slice(0, PAGE), next: commits.length > PAGE ? `${start} ${Number(before) + PAGE}` : null };
}

export function busyIn(own: string): GitState['busyWith'] {
  const files = [['rebase-merge', 'rebase'], ['rebase-apply/applying', 'git am'], ['rebase-apply', 'rebase'], ['MERGE_HEAD', 'merge'], ['CHERRY_PICK_HEAD', 'cherry-pick'], ['REVERT_HEAD', 'revert'], ['BISECT_START', 'bisect']] as const;
  return files.find(([name]) => existsSync(join(own, name)))?.[1] ?? null;
}

/** The commit that git goes back to when this is given up. */
export async function backTo(git: Git, own: string, what: NonNullable<GitState['busyWith']>): Promise<string> {
  const places = { rebase: ['rebase-merge/orig-head', 'rebase-apply/orig-head'], 'cherry-pick': ['sequencer/head'], revert: ['sequencer/head'], merge: [], bisect: [], clash: [], 'git am': [] }[what];
  for (const place of places) {
    const commit = await readFile(join(own, place), 'utf8').catch(() => null);
    if (commit) return commit.trim();
  }
  return (await git('rev-parse', '--verify', `${what === 'git am' ? 'ORIG_HEAD' : 'HEAD'}^{commit}`)).trim();
}

export async function stateOf(host: Host, top: string): Promise<Omit<GitState, 'saved' | 'discarded'>> {
  const git: Git = (...args) => host.git(top, args);
  const [branch, head, own, { changed }] = await Promise.all([ask(git, 'symbolic-ref', '--quiet', '--short', 'HEAD'), ask(git, 'rev-parse', '--verify', '--quiet', 'HEAD'), git('rev-parse', '--absolute-git-dir'), statusOf(host, top)]);
  const from = branch ? await upstreamOf(git, branch) : null;
  const [counts, unpushed] = head
    ? await Promise.all([from && git('rev-list', '--left-right', '--count', `${from.commit}...${head}`), branch ? commitsIn(git, [head, '--not', ...(from ? [from.commit] : ['--remotes'])]) : []])
    : [null, []];
  const [behind, ahead] = (counts ?? '0\t0').trim().split('\t').map(Number);
  const fetchedAt = await stat(join(own.trimEnd(), 'FETCH_HEAD')).then(({ mtimeMs }) => Math.round(mtimeMs), () => null);
  return {
    branch, head, busyWith: busyIn(own.trimEnd()) ?? (changed.some(({ index }) => index === 'u') ? 'clash' : null),
    upstream: from && { name: from.name, ahead: ahead!, behind: behind!, fetchedAt },
    unpushed, files: await filesFrom(top, changed),
  };
}

/** Git names a file twice when it is staged as deleted and is there again. */
async function filesFrom(top: string, changed: Changed[]): Promise<GitFile[]> {
  const files = new Map<string, Omit<GitFile, 'version'>>();
  const numbers = new Map(changed.map(({ path, staged }) => [path, staged ?? '']));
  for (const one of changed) {
    const isAgain = files.has(one.path);
    files.set(one.path, isAgain ? { path: one.path, from: null, change: 'changed', staged: 'part' } : { path: one.path, from: one.from, change: changeOf(one), staged: one.index === '.' || one.index === '?' || one.index === 'u' ? 'no' : one.file === '.' ? 'yes' : 'part' });
  }
  const all = await Promise.all([...files.values()].map(async (file) => {
    const about = await lstat(join(top, file.path)).catch(() => null);
    return { ...file, version: `${numbers.get(file.path)!.slice(0, 12)} ${about ? `${about.mtimeMs} ${about.size}` : ''}` };
  }));
  return all.sort((a, b) => (a.path < b.path ? -1 : 1));
}

function changeOf({ index, file }: Changed): GitFile['change'] {
  if (index === 'u') return 'conflict';
  if (file === 'D' || index === 'D') return 'deleted';
  if (index === 'R' || file === 'R') return 'renamed';
  return index === '?' || index === 'A' || index === 'C' || file === 'A' ? 'added' : 'changed';
}
