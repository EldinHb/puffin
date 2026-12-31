import { cpSync, existsSync, realpathSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { disk } from '../platform/index.ts';
import { fileSize, ProblemError, visible, withoutKeys } from '../protocol/index.ts';
import { isAncestor } from './commits.ts';
import { git, GitError } from './git.ts';
import { runsOwnHook } from './folder.ts';
import { checkUpload, largeFilesIn, uploadLargeFiles, type LargeFile } from './lfs.ts';
import { bring, refsOf } from './own-repository.ts';
import { isInside } from './paths.ts';
import { shellEnv } from './shell-env.ts';

// The only place that pushes. The agent asks for it, the user sees exactly what goes where, and what
// they saw is what is sent: a commit by its number, to an address and not to the name of a remote.

export interface PushRequest {
  /** Null for the current branch. */
  branch: string | null;
  /** Null for the remote that belongs to the branch. */
  remote: string | null;
  /** May overwrite commits on the remote. */
  force: boolean;
}

export interface PushPlan {
  repository: string;
  remote: string;
  /** Can hold a password. Show `address`. */
  url: string;
  address: string;
  branch: string;
  commit: string;
  /** Where the branch on the remote was, as far as this computer knows. It has to be there still. */
  base: string | null;
  adds: Commits;
  /** Commits that the remote loses. Only with force. */
  removes: Commits;
  /** Go along to the same address, before the commits. */
  largeFiles: LargeFile[];
  /** A message of these commits has something that looks like a key. */
  hasKey: boolean;
  /** The project checks a push with a hook, which does not run here. */
  skipsHook: boolean;
}

interface Commits {
  count: number;
  /** The newest ones, each with a short number and a title. */
  titles: string[];
}

const MOST_SHOWN = 30;
const MOST_SAID = 300;
const LONGEST = 120_000;
const PROTOCOLS = 'file:https:ssh';
/** The last line of a list that is cut off. */
const rest = (count: number, which: string) => (count > 0 ? [`  … and ${count} ${which} ${count === 1 ? 'one' : 'ones'}`] : []);
const NONE: Commits = { count: 0, titles: [] };
const refuse = (message: string, fix: string | null = null) => new ProblemError('invalid', message, fix);

/** Works out what a push would do. Contacts nobody. Null when the remote already has it. */
export async function planPush(repository: string, request: PushRequest): Promise<PushPlan | null> {
  const ask = (...args: string[]) => git(repository, args).catch(() => '');
  const branch = request.branch ?? (await ask('symbolic-ref', '--quiet', '--short', 'HEAD'));
  if (!branch) throw refuse('No branch is checked out.', 'Name the branch to push.');
  const commit = await ask('rev-parse', '--verify', '--quiet', '--end-of-options', `refs/heads/${branch}^{commit}`);
  if (!commit) throw refuse(`There is no branch ${branch}.`);

  const remotes = (await ask('remote')).split('\n').filter(Boolean);
  const remote =
    request.remote ??
    ((await ask('config', '--get', `branch.${branch}.pushRemote`)) ||
      (await ask('config', '--get', 'remote.pushDefault')) ||
      (await ask('config', '--get', `branch.${branch}.remote`)) ||
      (remotes.length === 1 ? remotes[0]! : 'origin'));
  if (!remotes.includes(remote)) throw refuse(`There is no remote ${remote}.`);
  const urls = (await git(repository, ['remote', 'get-url', '--push', '--all', remote])).split('\n').filter(Boolean);
  if (urls.length !== 1) throw refuse(`The remote ${remote} has several addresses to push to. Puffin pushes to one.`);
  const url = await finalUrl(repository, urls[0]!);

  const base = (await ask('rev-parse', '--verify', '--quiet', '--end-of-options', `refs/remotes/${remote}/${branch}^{commit}`)) || null;
  if (base === commit) return null;
  const removes = base ? await commits(repository, base, `^${commit}`) : NONE;
  if (removes.count && !request.force) {
    throw refuse('The branch on the remote has commits that yours does not have.', 'Bring them in first, or ask for a push with force.');
  }
  const range = [commit, ...(base ? [`^${base}`] : ['--not', `--remotes=${remote}`])];
  const adds = await commits(repository, ...range);
  const messages = await git(repository, ['log', '--format=%B', ...range]);
  const largeFiles = await largeFilesIn(repository, range);
  if (largeFiles.length) await checkUpload(repository, commit, url, largeFiles);
  const skipsHook = await runsOwnHook(repository, 'pre-push');
  return { repository, remote, url, address: withoutPassword(url), branch, commit, base, adds, removes, largeFiles, hasKey: withoutKeys(messages) !== messages, skipsHook };
}

export function describePush({ address, branch, commit, base, adds, removes, largeFiles, hasKey, skipsHook }: PushPlan) {
  const list = (title: string, { count, titles }: Commits) =>
    count ? ['', `${title} (${count}):`, ...titles.map((one) => `  ${one}`), ...rest(count - titles.length, 'older')] : [];
  const bytes = largeFiles.reduce((sum, { size }) => sum + size, 0);
  const detail = [
    `To: ${address}`,
    `Branch: ${branch}${base ? '' : ' (new on the remote, as far as this computer knows)'}`,
    `Commit: ${commit}`,
    ...list('Commits that are added', adds),
    ...list('Commits that the remote LOSES', removes),
    ...(largeFiles.length
      ? ['', `Large files (LFS) that go along (${largeFiles.length}, together ${fileSize(bytes)}):`, ...largeFiles.slice(0, MOST_SHOWN).map(({ path, size }) => `  ${path} (${fileSize(size)})`), ...rest(largeFiles.length - MOST_SHOWN, 'other')]
      : []),
    '',
    ...(hasKey ? ['A commit message has something that looks like a key or a password. Everybody who can read the repository can read it.', ''] : []),
    'Only this branch is sent: no tags and no other branches.',
    ...(skipsHook ? ['The pre-push hook of this project does NOT run. What it checks is not checked now.'] : []),
  ].join('\n');
  return removes.count
    ? { title: 'Overwrite a branch on the remote', detail, reason: `This is a push with force. ${removes.count === 1 ? '1 commit disappears' : `${removes.count} commits disappear`} from the branch on the remote, also for others.` }
    : { title: 'Push to a remote', detail, reason: 'It sends your commits to another place.' };
}

/** Does exactly what was shown, or nothing. */
export async function push(plan: PushPlan, request: PushRequest, signal: AbortSignal) {
  if (!isDeepStrictEqual(await planPush(plan.repository, request), plan)) {
    throw refuse('The branch or the remote changed while the question was open. Nothing was pushed.', 'Ask again.');
  }
  await send(plan, signal);
}

async function send(plan: PushPlan, signal: AbortSignal) {
  await inCleanRepository(plan.repository, plan.url, async (folder, remote) => {
    // The user's own settings may replace a part of the address. That was done before it was shown.
    if ((await git(folder, ['remote', 'get-url', '--push', remote], { isOurs: true })) !== plan.url) throw refuse('Your git settings replace this address twice. Puffin cannot show where it would go.');
    const branch = `refs/heads/${plan.branch}`;
    const env = await signIn();
    // First, so that the remote never has a commit without its files.
    if (plan.largeFiles.length) await uploadLargeFiles(plan.repository, folder, remote, plan.largeFiles, env, signal);
    const options = [
      '--porcelain', '--no-verify', '--no-follow-tags', '--no-signed', '--no-mirror', '--no-prune', '--recurse-submodules=no',
      // Refused when the remote is not where we said it was, so nothing else can be added or lost.
      `--force-with-lease=${branch}:${plan.base ?? ''}`,
    ];
    await git(folder, ['push', ...options, remote, `${plan.commit}:${branch}`], {
      env: { ...env, GIT_ALLOW_PROTOCOL: PROTOCOLS },
      settings: [['push.pushOption', '']],
      timeout: LONGEST,
      isOurs: true,
      signal,
    }).catch((error: unknown) => {
      throw new ProblemError('invalid', `The push did not work. ${error instanceof GitError ? error.reason : ''}`.trim());
    });
  });
  // As git itself does after a push. When it cannot, only the next question shows too many commits.
  await git(plan.repository, ['update-ref', '--no-deref', `refs/remotes/${plan.remote}/${plan.branch}`, plan.commit, plan.base ?? '']).catch(() => {});
}

// ---- For a branch that Puffin follows by itself. Nobody sees these before they happen. ----

export interface RemoteBranch {
  remote: string;
  branch: string;
}

/** The one address of a remote, for a push. */
async function pushUrl(repository: string, remote: string): Promise<string> {
  const urls = (await git(repository, ['remote', 'get-url', '--push', '--all', remote]).catch(() => '')).split('\n').filter(Boolean);
  if (urls.length !== 1) throw refuse(urls.length ? `The remote ${remote} has several addresses to push to. Puffin pushes to one.` : `There is no remote ${remote} any more.`);
  return finalUrl(repository, urls[0]!);
}

const unreachable = (error: unknown) => new ProblemError('github-unavailable', `Git could not reach the remote. ${error instanceof GitError ? error.reason : ''}`.trim(), 'Look whether you are online, and whether `git fetch` works in a terminal.');

/** The commit that the branch has there now. Null when it is not there. */
export async function tipOf(repository: string, { remote, branch }: RemoteBranch, signal?: AbortSignal): Promise<string | null> {
  const env = { ...(await signIn()), GIT_ALLOW_PROTOCOL: PROTOCOLS };
  const said = await inCleanRepository(repository, await pushUrl(repository, remote), (folder, name) =>
    git(folder, ['ls-remote', '--refs', name, `refs/heads/${branch}`], { env, timeout: LONGEST, isOurs: true, signal }).catch((error: unknown) => {
      throw unreachable(error);
    }),
  );
  return said.split('\n').map((line) => line.split('\t')).find(([, ref]) => ref === `refs/heads/${branch}`)?.[0] ?? null;
}

/** What a remote has now, at the address to which a push goes. */
export interface RemoteNow {
  /** Can hold a password. */
  url: string;
  /** The branch that it calls its default one. Null when it does not say. */
  head: string | null;
  tips: Map<string, string>;
}

/** All branches that a remote has now, with its default one, in one question. */
export async function branchesThere(repository: string, remote: string, signal?: AbortSignal): Promise<RemoteNow> {
  const env = { ...(await signIn()), GIT_ALLOW_PROTOCOL: PROTOCOLS };
  const url = await pushUrl(repository, remote);
  const said = await inCleanRepository(repository, url, (folder, name) =>
    git(folder, ['ls-remote', '--symref', name, 'HEAD', 'refs/heads/*'], { env, timeout: LONGEST, isOurs: true, signal }).catch((error: unknown) => {
      throw unreachable(error);
    }),
  );
  let head: string | null = null;
  const tips = new Map<string, string>();
  for (const [what = '', ref = ''] of said.split('\n').map((line) => line.split('\t'))) {
    if (ref === 'HEAD' && what.startsWith('ref: refs/heads/')) head = what.slice('ref: refs/heads/'.length);
    else if (ref.startsWith('refs/heads/')) tips.set(ref.slice('refs/heads/'.length), what);
  }
  return { url, head, tips };
}

/** Why a branch did not go, as far as the remote said. */
export interface NotRemoved {
  error: ProblemError;
  /** Nobody can say that the commit is still there: it may be removed all the same. */
  mayBeGone: boolean;
}

/**
 * Removes branches at this address, each only while it is at this commit there. Nothing else is sent. For each branch it says why it is
 * not removed, or null when it is. When a part did not work, the remote is asked again which ones are gone.
 */
export async function removeThere(repository: string, url: string, branches: { branch: string; commit: string }[], signal?: AbortSignal): Promise<Map<string, NotRemoved | null>> {
  return inCleanRepository(repository, url, async (folder, remote) => {
    if ((await git(folder, ['remote', 'get-url', '--push', remote], { isOurs: true })) !== url) throw refuse('Your git settings replace this address twice. Puffin cannot show where it would go.');
    const env = { ...(await signIn()), GIT_ALLOW_PROTOCOL: PROTOCOLS };
    const options = [
      '--porcelain', '--no-verify', '--no-follow-tags', '--no-signed', '--no-mirror', '--no-prune', '--recurse-submodules=no',
      // Refused for a branch that is not where the user saw it, so no commit that they did not see can go.
      ...branches.map(({ branch, commit }) => `--force-with-lease=refs/heads/${branch}:${commit}`),
    ];
    const failed = await git(folder, ['push', ...options, remote, ...branches.map(({ branch }) => `:refs/heads/${branch}`)], { env, settings: [['push.pushOption', '']], timeout: LONGEST, isOurs: true, signal }).then(() => null, (error: unknown) => {
      if (!(error instanceof GitError)) throw error;
      return error;
    });
    const outcomes = new Map<string, NotRemoved | null>(branches.map(({ branch }) => [branch, null]));
    if (!failed) return outcomes;
    // What the remote answered for each: a flag, what was sent, and in words how it went.
    const told = failed.output.split('\n').map((line) => line.split('\t'));
    const left = await git(folder, ['ls-remote', '--refs', remote, 'refs/heads/*'], { env, timeout: LONGEST, isOurs: true, signal }).then(
      (said) => new Map(said.split('\n').map((line): [string, string] => [line.split('\t')[1] ?? '', line.split('\t')[0]!])),
      () => null,
    );
    for (const { branch, commit } of branches) {
      const ref = `refs/heads/${branch}`;
      const [flag, , words = ''] = told.find(([, refs]) => refs?.endsWith(`:${ref}`)) ?? [];
      if (flag === '-') continue;
      // What the remote said no to, or what git saw before it sent anything. "[remote failure]" is no answer: it may have been done.
      const isRefused = flag === '!' && /^\[(remote )?rejected\]/.test(words);
      // Without an answer for it, only the remote itself can say.
      if (!isRefused && left && !left.has(ref)) continue;
      const name = visible(branch);
      const not = (error: ProblemError, mayBeGone = false) => outcomes.set(branch, { error, mayBeGone });
      if (words.includes('stale info')) not(new ProblemError('outdated', `${name} has another commit on the remote than you saw, or is gone. Nothing was removed there.`, 'Look at the list again.'));
      else if (isRefused) not(new ProblemError('command-failed', `The remote did not remove ${name}: ${visible(words).slice(0, MOST_SAID)}`));
      else if (!left) not(new ProblemError('github-unavailable', `Puffin lost the connection, and does not know whether ${name} was removed on the remote.`, 'Look at the list again when you are online.'), true);
      else if (left.get(ref) === commit) not(refuse(`The push that removes ${name} did not work. ${failed.reason}`));
      // Removed, and then made again by somebody, or moved before anything was done.
      else not(new ProblemError('outdated', `Puffin got no answer, and ${name} is at another commit on the remote now. It may have been removed first.`, 'Look at the list again.'), true);
    }
    return outcomes;
  });
}

/** The address from where `git pull` of the user gets it. A push can go to another one, such as a fork. */
async function pullUrl(repository: string, remote: string): Promise<string> {
  const url = await git(repository, ['remote', 'get-url', remote]).catch(() => '');
  if (!url) throw refuse(`There is no remote ${remote} any more.`);
  return finalUrl(repository, url, 'fetch');
}

/** Gives the newest commit of the branch there the name `as` here. No branch of the user moves. */
export async function fetchTip(repository: string, { remote, branch }: RemoteBranch, as: string, signal?: AbortSignal, from: 'push' | 'fetch' = 'push'): Promise<string> {
  const env = { ...(await signIn()), GIT_ALLOW_PROTOCOL: PROTOCOLS };
  const quiet = ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', '--no-auto-maintenance'];
  await inCleanRepository(repository, await (from === 'push' ? pushUrl : pullUrl)(repository, remote), async (folder, name) => {
    await git(folder, [...quiet, name, `+refs/heads/${branch}:refs/heads/there`], { env, timeout: LONGEST, isOurs: true, signal }).catch((error: unknown) => {
      throw unreachable(error);
    });
    await git(repository, [...quiet, folder, `+refs/heads/there:${as}`], { env: { GIT_ALLOW_PROTOCOL: 'file' } });
  });
  return git(repository, ['rev-parse', '--verify', `${as}^{commit}`]);
}

/** Exactly this commit to exactly this branch, which has to be at `base` still. It only adds. */
export async function pushCommit(repository: string, { remote, branch }: RemoteBranch, commit: string, base: string, signal: AbortSignal) {
  if (!(await isAncestor(repository, base, commit))) throw refuse('This would take commits off the branch, so nothing was pushed.');
  const url = await pushUrl(repository, remote);
  const range = [commit, `^${base}`];
  const largeFiles = await largeFilesIn(repository, range);
  if (largeFiles.length) await checkUpload(repository, commit, url, largeFiles);
  await send({ repository, remote, url, address: withoutPassword(url), branch, commit, base, adds: NONE, removes: NONE, largeFiles, hasKey: false, skipsHook: false }, signal);
}

/**
 * After a push from a copy: the user's own repository knows it too, as after a push of their own. Only
 * when its remote of that name goes to the same address, and nobody moved what it knew meanwhile.
 */
export async function tellOwner({ repository, remote, url, branch, commit, base }: PushPlan, owner: string) {
  const urls = (await git(owner, ['remote', 'get-url', '--push', '--all', remote])).split('\n').filter(Boolean);
  if (urls.length !== 1 || (await finalUrl(owner, urls[0]!)) !== url) return;
  const ref = `refs/remotes/${remote}/${branch}`;
  if (((await refsOf(owner, ref)).get(ref)?.commit ?? null) !== base) return;
  await bring(repository, owner, [commit]);
  await git(owner, ['update-ref', '--no-deref', ref, commit, base ?? '']);
}

/** What the user's own git needs to sign in there. */
export async function signIn(): Promise<Record<string, string>> {
  const { SSH_AUTH_SOCK, HTTPS_PROXY, https_proxy, NO_PROXY, no_proxy } = await shellEnv();
  return Object.fromEntries(Object.entries({ SSH_AUTH_SOCK, HTTPS_PROXY, https_proxy, NO_PROXY, no_proxy }).filter((one): one is [string, string] => Boolean(one[1])));
}

async function commits(repository: string, ...range: string[]): Promise<Commits> {
  const count = Number(await git(repository, ['rev-list', '--count', ...range]));
  const lines = await git(repository, ['rev-list', `--max-count=${MOST_SHOWN}`, '--no-commit-header', '--format=%h %s', ...range]);
  return { count, titles: lines.split('\n').filter(Boolean) };
}

/**
 * A new, empty repository that only borrows the commits. The project's own git settings and hooks
 * could send a push elsewhere or start a program; here they do not count. The user's own do.
 */
async function inCleanRepository<T>(repository: string, url: string, work: (folder: string, remote: string) => Promise<T>): Promise<T> {
  const folder = await mkdtemp(join(tmpdir(), 'puffin-push-'));
  try {
    const format = await git(repository, ['rev-parse', '--show-object-format']);
    await git(folder, ['init', '--quiet', '--bare', '--template=', `--object-format=${format}`, folder]);
    const path = async (name: string) => resolve(repository, await git(repository, ['rev-parse', '--git-path', name]));
    await writeFile(join(folder, 'objects/info/alternates'), `${JSON.stringify(await path('objects'))}\n`);
    const shallow = await path('shallow');
    if (existsSync(shallow)) cpSync(shallow, join(folder, 'shallow'));
    const remote = `puffin-${randomUUID()}`;
    await git(folder, ['config', `remote.${remote}.url`, url], { isOurs: true });
    return await work(folder, remote);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/** The address git would really use, after the user's own `insteadOf` settings. */
async function finalUrl(repository: string, given: string, use: 'push' | 'fetch' = 'push'): Promise<string> {
  const isPlainPath = !/^[\w+.-]+:/.test(given) && !/^[^/]+:/.test(given);
  const url = await inCleanRepository(repository, isPlainPath ? resolve(repository, given) : given, (folder, remote) =>
    git(folder, ['remote', 'get-url', ...(use === 'push' ? ['--push'] : []), remote], { isOurs: true }),
  );
  if (/^(https|ssh):\/\//i.test(url) || (/^[^/:]+:/.test(url) && !/^[\w+.-]+::?\/\//.test(url) && !/^[\w+.-]+::/.test(url))) return url;
  const path = /^file:\/\//i.test(url) ? fileURLToPath(url) : url;
  if (!isAbsolute(path)) throw refuse('Puffin pushes to https and ssh addresses, and to folders on this computer.');
  // The agent can write in the project and in temporary folders. A repository it made there could run its hooks outside the sandbox.
  if (!existsSync(path)) throw refuse(`There is nothing at ${path}.`);
  const real = realpathSync.native(path);
  for (const place of [repository, realpathSync.native(tmpdir()), ...disk.temporary]) {
    if (isInside(place, real)) throw refuse('Puffin does not push to a folder that the agent can write in.');
  }
  return url;
}

export function withoutPassword(url: string): string {
  return url.replace(/^(https?:\/\/)[^/@]*@/i, '$1•••@').replace(/^(ssh:\/\/[^/:@]*):[^/@]*@/i, '$1:•••@');
}
