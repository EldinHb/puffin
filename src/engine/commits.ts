import { ProblemError } from '../protocol/index.ts';
import { styleOf } from './branch-names.ts';
import { git, GitError, nullIfNone, once, settingsOf, withOwnSettings, type Entry } from './git.ts';
import { shellEnv } from './shell-env.ts';

export { nullIfNone };

// Commits that the engine makes without touching a file.

/** Someone may have to type a password or touch a key. */
const SIGN_TIME = 120_000;

/** A commit that only Puffin uses, to keep something. */
export const hiddenCommit = (repository: string, tree: string, parents: string[], message = 'Puffin') =>
  git(repository, ['commit-tree', tree, ...[...new Set(parents)].flatMap((one) => ['-p', one])], { input: message });

/** A commit in the user's name, signed when they do that for their own. With `author` they only bring along the work of that one. */
export async function commitAsUser(repository: string, tree: string, parent: string | string[], message: string, author?: Record<string, string>): Promise<string> {
  const settings = await settingsOf(repository);
  const last = (name: string, isOwn = false) => settings.findLast((one) => one.name === name && !(isOwn && ['local', 'worktree'].includes(one.scope)))?.value;
  const shell = await shellEnv();
  const who = (role: 'author' | 'committer') => {
    const upper = `GIT_${role.toUpperCase()}`;
    const name = shell[`${upper}_NAME`] || last(`${role}.name`) || last('user.name');
    const email = shell[`${upper}_EMAIL`] || last(`${role}.email`) || last('user.email') || shell.EMAIL;
    if (name && email) return { [`${upper}_NAME`]: name, [`${upper}_EMAIL`]: email };
    throw new ProblemError('cannot-accept', 'Git does not know who you are, and a commit needs a name. Nothing was changed.', 'Run `git config --global user.name "Your Name"` and `git config --global user.email you@example.com`, then accept again.');
  };
  const env: Record<string, string> = { ...(author ?? who('author')), ...who('committer') };
  const args = ['commit-tree', tree, ...[parent].flat().flatMap((one) => ['-p', one])];
  if (!isTrue(last('commit.gpgsign'))) return git(repository, args, { env, input: message });

  // How to sign can come from the repository, but which program does it only from the user.
  const chosen = ['user.signingkey', 'gpg.format'].flatMap((name): [string, string][] => (last(name) ? [[name, last(name)!]] : []));
  for (const name of ['SSH_AUTH_SOCK', 'GNUPGHOME', 'GPG_TTY', 'GPG_AGENT_INFO']) if (shell[name]) env[name] = shell[name];
  return withOwnSettings(repository, { filters: false }, (run) => run([...args, '-S'], message, { env, settings: chosen, timeout: SIGN_TIME })).catch((error: unknown) => {
    if (!(error instanceof GitError)) throw error;
    throw new ProblemError('cannot-accept', 'You sign your commits, and git could not sign this one. Nothing was changed.', 'Make a signed commit in a terminal to see what is wrong, then accept again. Or turn it off for this repository with `git config commit.gpgsign false`.');
  });
}

const isTrue = (value: string | undefined) => value !== undefined && ['', 'true', 'yes', 'on', '1'].includes(value.toLowerCase());

/** What each side has at a path that clashes. Without one, that side does not have it. */
export type Sides = Map<string, { ours?: Entry; theirs?: Entry }>;
export interface Merged {
  /** With conflict markers in the files that clash, as far as git could put any. */
  tree: string;
  sides: Sides;
}

/** Reads lines such as "100644 <oid> 2<tab>path": 2 is ours, 3 theirs, and 1 where both came from. */
export function sidesOf(lines: string[]): Sides {
  const sides: Sides = new Map();
  for (const line of lines) {
    const [mode, oid, stage] = line.slice(0, line.indexOf('\t')).split(' ') as [string, string, string];
    const path = line.slice(line.indexOf('\t') + 1);
    sides.set(path, { ...sides.get(path), ...(stage === '2' && { ours: { mode, oid } }), ...(stage === '3' && { theirs: { mode, oid } }) });
  }
  return sides;
}

/** Brings two commits together without touching a file. */
export async function mergeCommits(repository: string, ours: string, theirs: string): Promise<Merged> {
  const output = await withOwnSettings(repository, { filters: false }, (run) => run(['merge-tree', '--write-tree', '-z', '--no-messages', ours, theirs])).catch((error: unknown) => {
    if (error instanceof GitError && error.exitCode === 1 && error.output) return error.output;
    if (error instanceof GitError && error.exitCode === 129) throw new ProblemError('cannot-accept', 'Your git is too old for this. Nothing was changed.', 'Install git 2.38 or newer, then try again.');
    throw error;
  });
  const [tree, ...lines] = output.split('\0').filter(Boolean);
  return { tree: tree!, sides: sidesOf(lines) };
}

/** The same, with what both came from given instead of looked up. */
export async function mergeFrom(repository: string, base: string, ours: string, theirs: string) {
  const from = await hiddenCommit(repository, await treeOf(repository, base), []);
  const [one, other] = await Promise.all([ours, theirs].map(async (tree) => hiddenCommit(repository, tree, [from])));
  return mergeCommits(repository, one!, other!);
}

export const isAncestor = async (repository: string, one: string, of: string) => (await git(repository, ['merge-base', '--is-ancestor', one, of]).catch(nullIfNone)) !== null;

export const pathsBetween = async (repository: string, one: string, other: string) => (await git(repository, ['diff-tree', '-r', '-z', '--name-only', '--no-renames', one, other])).split('\0').filter(Boolean);
/** A commit that is named by its number holds the same for good, so one operation asks it once. A name such as a branch can move. */
const ofCommit = <T>(what: string, repository: string, commit: string, ask: () => Promise<T>) => (/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit) ? once(`${what} ${repository} ${commit}`, ask) : ask());
/** All of a commit as git keeps it, with the whole of its message. */
export const commitText = (repository: string, commit: string) => ofCommit('text', repository, commit, () => git(repository, ['cat-file', 'commit', commit], { isWhole: true }));
export const treeOf = (repository: string, commit: string) => ofCommit('tree', repository, commit, () => git(repository, ['rev-parse', '--verify', `${commit}^{tree}`]));
export const parentsOf = async (repository: string, commit: string) => [...(await ofCommit('parents', repository, commit, async () => (await git(repository, ['rev-list', '--no-walk', '--parents', commit])).split(' ').slice(1)))];
export const commitAt = (repository: string, name: string) => git(repository, ['rev-parse', '--verify', '--quiet', `${name}^{commit}`]).catch(nullIfNone);
export const branchOf = (folder: string) => git(folder, ['symbolic-ref', '--quiet', '--short', 'HEAD']).catch(nullIfNone);

/** The names of the newest branches, as an example for a new one. */
export const newestBranches = (repository: string): Promise<string[]> =>
  git(repository, ['for-each-ref', '--sort=-committerdate', '--count=50', '--format=%(refname)', 'refs/heads', 'refs/remotes']).then((text) => styleOf(text.split('\n')), () => []);

const MOST_SUBJECTS = 5;
/** In characters. */
const LONGEST_SUBJECT = 100;

/** The first lines of the newest commits, without some. */
export const newestSubjects = (repository: string, without: string[]): Promise<string[]> =>
  git(repository, ['log', `--max-count=${MOST_SUBJECTS}`, '--no-merges', '--no-show-signature', '--format=%s']).then((text) => text.split('\n').filter((line) => line && !without.includes(line)).map((line) => line.slice(0, LONGEST_SUBJECT)), () => []);
