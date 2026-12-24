import { appendFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { ProblemError } from '../protocol/index.ts';
import { fillWorktree, git, GitError, uncommittedIn } from './git.ts';
import { isInside, realPath } from './paths.ts';
import { withoutPassword } from './push.ts';

// Git keeps in one file which branch follows which, and which programs it starts. So that file is
// closed for the agent's commands, and Puffin does the harmless changes in it for them.

export const GIT_ACTIONS = ['follow', 'rename-branch', 'add-remote', 'change-remote', 'remove-remote', 'set', 'add-worktree', 'remove-worktree'] as const;

export interface GitRequest {
  action: (typeof GIT_ACTIONS)[number];
  /** Of a remote or a setting, or the new name of a branch. */
  name: string | null;
  branch: string | null;
  /** An address, the value of a setting, a remote branch or a folder. */
  value: string | null;
}

export interface GitChange {
  /** What the user is asked first. Null when nothing can go wrong with it. */
  question: { title: string; detail: string; reason: string } | null;
  /** Resolves to what the agent should know. */
  run: () => Promise<{ text: string; worktree: string | null }>;
}

/** Settings that start no program and only count in this project. */
const HARMLESS = new Set(
  `user.name user.email pull.rebase pull.ff merge.ff merge.conflictstyle rebase.autostash rebase.autosquash rerere.enabled fetch.prune
  push.default push.autosetupremote core.ignorecase core.autocrlf core.eol core.filemode core.longpaths branch.autosetuprebase
  branch.autosetupmerge diff.algorithm diff.renames status.showuntrackedfiles commit.verbose`.split(/\s+/),
);

const refuse = (message: string, fix: string | null = null) => new ProblemError('invalid', message, fix);

/** Checks the request and says what it would do. Changes nothing yet. */
export async function planGitChange(repository: string, folder: string, { action, name, branch, value }: GitRequest): Promise<GitChange> {
  const need = (given: string | null, what: string) => {
    // eslint-disable-next-line no-control-regex -- These could write a second setting.
    if (!given || given.startsWith('-') || /[\x00-\x1f\x7f]/.test(given)) throw refuse(`“${action}” needs ${what}.`);
    return given;
  };
  const remotes = (await git(repository, ['remote'])).split('\n').filter(Boolean);
  const branchNamed = async (given: string | null) => {
    const found = given ?? (await git(repository, ['symbolic-ref', '--quiet', '--short', 'HEAD']).catch(() => ''));
    if (!(await isBranch(repository, need(found, 'a branch')))) throw refuse(`There is no branch ${found}.`);
    return found;
  };
  const known = () => {
    if (!remotes.includes(need(name, 'the name of a remote'))) throw refuse(`There is no remote ${name}.`);
    return name!;
  };
  const change = (question: GitChange['question'], text: string, ...commands: string[][]): GitChange => ({
    question,
    run: async () => {
      for (const command of commands) await attempt(repository, command);
      return { text, worktree: null };
    },
  });

  switch (action) {
    case 'follow': {
      const local = await branchNamed(branch);
      const target = need(value, 'the remote branch as value, such as origin/main');
      const remote = remotes.filter((one) => target.startsWith(`${one}/`)).sort((a, b) => b.length - a.length)[0];
      if (!remote || !(await exists(repository, `refs/remotes/${target}`))) throw refuse(`This computer knows no remote branch ${target}.`, 'Fetch first, or push the branch.');
      return change(null, `${local} now follows ${target}.`, ...follow(local, remote, target.slice(remote.length + 1)));
    }
    case 'rename-branch': {
      const from = await branchNamed(branch);
      const to = need(name, 'the new name');
      if (!(await isBranchName(repository, to))) throw refuse(`${to} cannot be the name of a branch.`);
      if (await isBranch(repository, to)) throw refuse(`There already is a branch ${to}.`);
      return change(null, `${from} is now called ${to}.`, ['branch', '-m', '--', from, to]);
    }
    case 'add-remote':
    case 'change-remote': {
      const remote = action === 'add-remote' ? need(name, 'a name') : known();
      if (action === 'add-remote' && (remotes.includes(remote) || !/^\w[\w.-]*$/.test(remote))) throw refuse(remotes.includes(remote) ? `There already is a remote ${remote}.` : `${remote} cannot be the name of a remote.`);
      const address = need(value, 'the address as value');
      if (/^[\w+.-]+::/.test(address)) throw refuse('Puffin does not use this kind of address.');
      const before = action === 'change-remote' ? await git(repository, ['remote', 'get-url', '--all', remote]) : null;
      const detail = [`Name: ${remote}`, ...(before ? [`Address now: ${before.split('\n').map(withoutPassword).join(', ')}`] : []), `${before ? 'New address' : 'Address'}: ${withoutPassword(address)}`].join('\n');
      return change(
        { title: before ? 'Change the address of a remote' : 'Add a remote', detail, reason: 'Commits can be fetched from it, and later be pushed to it. Puffin still asks for each push.' },
        `${remote} is now ${withoutPassword(address)}.`,
        before ? ['remote', 'set-url', '--', remote, address] : ['remote', 'add', '--', remote, address],
      );
    }
    case 'remove-remote': {
      const remote = known();
      return change({ title: 'Remove a remote', detail: `Name: ${remote}`, reason: 'What this computer knows of its branches goes away. The remote itself stays as it is.' }, `${remote} is removed.`, ['remote', 'remove', remote]);
    }
    case 'set': {
      const setting = need(name, 'the name of a setting');
      if (!HARMLESS.has(setting.toLowerCase())) throw refuse(`Puffin does not change ${setting}.`, 'Ask the user to do it in a terminal.');
      const to = need(value, 'a value');
      return change({ title: 'Change a git setting', detail: `${setting} = ${to}`, reason: 'It counts for this project, also outside Puffin.' }, `${setting} is now ${to}.`, ['config', '--local', setting, to]);
    }
    case 'add-worktree':
      return addWorktree(repository, folder, need(branch, 'a branch'), value === null ? null : need(value, 'a folder'));
    case 'remove-worktree':
      return removeWorktree(repository, folder, need(value, 'its folder as value'));
  }
}

async function addWorktree(repository: string, folder: string, branch: string, given: string | null): Promise<GitChange> {
  if (!(await isBranchName(repository, branch))) throw refuse(`${branch} cannot be the name of a branch.`);
  const path = realPath(resolve(folder, given ?? join('.worktrees', branch.replaceAll('/', '-'))));
  if (path === folder || !isInside(folder, path)) throw refuse('A worktree has to be inside the project, because the agent cannot write anywhere else.', 'Leave out the folder to use .worktrees.');
  const name = relative(folder, path);
  if (name.split(sep).some((part) => /^\.(git|claude)$/i.test(part))) throw refuse('This folder cannot hold a worktree.');
  if (existsSync(path)) throw refuse(`${name} already exists.`);
  const isNew = !(await isBranch(repository, branch));
  // Without this name git would look for a remote branch by itself, which is what we want then.
  const isRemote = isNew && (await git(repository, ['for-each-ref', '--format=%(refname)', `refs/remotes/*/${branch}`])) !== '';
  return {
    question: {
      title: 'Add a worktree',
      detail: `Folder: ${name}\nBranch: ${branch}${isRemote ? ' (from the remote)' : isNew ? ' (new)' : ''}`,
      reason: 'The agent works in it without further questions. Checkpoints do not hold what is in it: only commits there can be found again.',
    },
    run: async () => {
      mkdirSync(dirname(path), { recursive: true });
      await attempt(repository, ['worktree', 'add', '--quiet', '--no-checkout', ...(isNew && !isRemote ? ['-b', branch, '--', path] : ['--', path, branch])]);
      await fillWorktree(path);
      await hide(repository, path);
      return { text: `The worktree is in ${name}, on the branch ${branch}.`, worktree: path };
    },
  };
}

async function removeWorktree(repository: string, folder: string, given: string): Promise<GitChange> {
  const path = realPath(resolve(folder, given));
  if (!(await worktreesIn(repository, folder)).includes(path)) throw refuse(`There is no worktree of this project in ${given}.`);
  const found = await uncommittedIn(path);
  const changes = found ? [...found.changed, ...found.ignored] : [];
  return {
    question: {
      title: 'Remove a worktree',
      detail: [`Folder: ${relative(folder, path)}`, ...(changes.length ? ['', 'Files that are not committed and get lost:', ...changes.slice(0, 30).map((one) => `  ${one}`), ...(changes.length > 30 ? [`  … and ${changes.length - 30} more`] : [])] : [found ? 'Everything in it is committed.' : 'Puffin could not look which files in it are not committed.'])].join('\n'),
      reason: 'The branch and its commits stay. No checkpoint has the files that are not committed.',
    },
    run: async () => {
      await attempt(repository, ['worktree', 'remove', '--force', '--', path]);
      return { text: 'The worktree is removed. Its branch is still there.', worktree: null };
    },
  };
}

/** Otherwise git would take the worktree for a part of the project. */
async function hide(repository: string, path: string) {
  const inside = `/${relative(repository, path).split(sep).join('/')}/`;
  if (await git(repository, ['check-ignore', '--quiet', '--', path]).then(() => true, () => false)) return;
  const common = await gitFolderOf(repository);
  const exclude = join(common, 'info/exclude');
  // A link there could lead to any file of the user.
  if (realPath(exclude) !== exclude) throw refuse('The worktree is there, but git’s list of ignored files is a link, so Puffin did not add it to that.');
  mkdirSync(dirname(exclude), { recursive: true });
  appendFileSync(exclude, `\n${inside.replace(/[\\*?[\] ]/g, '\\$&')}\n`);
}

/** Other worktrees of this repository that are inside the project. */
export async function worktreesIn(repository: string, folder: string): Promise<string[]> {
  const list = await git(repository, ['worktree', 'list', '--porcelain', '-z']);
  return list
    .split('\0')
    .flatMap((line) => (line.startsWith('worktree ') ? [realPath(line.slice('worktree '.length))] : []))
    .filter((path) => path !== repository && path !== folder && isInside(folder, path) && existsSync(path));
}

/** What git keeps about the other worktrees, such as the folder of the user: what is staged, and which commit their branch is at. */
export async function ofOtherWorktrees(repository: string, gitFolder: string): Promise<string[]> {
  const list = (await git(repository, ['worktree', 'list', '--porcelain', '-z'])).split('\0\0').map((one) => one.split('\0'));
  const found = await Promise.all(
    list.map(async (lines) => {
      const place = lines[0]!.slice('worktree '.length);
      if (isInside(repository, realPath(place)) || !existsSync(place)) return [];
      const own = await git(place, ['rev-parse', '--absolute-git-dir']).catch(() => gitFolder);
      const branch = lines.find((line) => line.startsWith('branch '))?.slice('branch '.length);
      return [...['index', 'HEAD'].map((name) => join(own, name)), ...(branch ? [join(gitFolder, branch)] : [])].flatMap((path) => [path, `${path}.lock`]);
    }),
  );
  return found.flat();
}

/** Where git keeps its things: elsewhere when the project is a part of a repository, or a linked worktree. */
export const gitFolderOf = async (repository: string) => realPath(resolve(repository, await git(repository, ['rev-parse', '--git-common-dir'])));

/** The branches with what each follows. */
export type Branches = Map<string, string>;

export async function branchesOf(repository: string): Promise<Branches> {
  const lines = await git(repository, ['for-each-ref', '--format=%(refname:lstrip=2) %(upstream)', 'refs/heads']);
  return new Map(lines.split('\n').filter(Boolean).map((line) => [line.slice(0, line.indexOf(' ')), line.slice(line.indexOf(' ') + 1)]));
}

/**
 * Finishes what a command could not write in the settings. A new branch that was made from a remote
 * one follows it, as git does by itself; the settings of a deleted branch go. Returns what the agent
 * should know, and changes the map.
 */
export async function settleBranches(repository: string, before: Branches, command: string): Promise<string[]> {
  const now = await branchesOf(repository);
  const done: string[] = [];
  const setup = (await git(repository, ['config', '--get', 'branch.autoSetupMerge']).catch(() => 'true')).toLowerCase();
  const remotes = (await git(repository, ['remote'])).split('\n').filter(Boolean);
  for (const [branch, upstream] of now) {
    if (before.has(branch) || upstream || setup === 'false' || /--no-track\b/.test(command)) continue;
    const history = await git(repository, ['reflog', 'show', '--format=%gs', `refs/heads/${branch}`, '--']).catch(() => '');
    const from = /^branch: Created from (?:refs\/remotes\/)?(.+)$/.exec(history.split('\n').at(-1) ?? '')?.[1];
    const remote = remotes.find((one) => from?.startsWith(`${one}/`));
    if (!from || !remote || !(await exists(repository, `refs/remotes/${from}`)) || (await isBranch(repository, from))) continue;
    if (setup === 'simple' && from !== `${remote}/${branch}`) continue;
    for (const one of follow(branch, remote, from.slice(remote.length + 1))) await attempt(repository, one);
    done.push(`The branch ${branch} follows ${from}.`);
  }
  for (const branch of before.keys()) {
    if (!now.has(branch)) await git(repository, ['config', '--local', '--remove-section', `branch.${branch}`]).catch(() => {}); // It may have had none.
  }
  before.clear();
  for (const [branch, upstream] of now) before.set(branch, upstream);
  return done;
}

const follow = (branch: string, remote: string, remoteBranch: string) => [
  ['config', '--local', `branch.${branch}.remote`, remote],
  ['config', '--local', `branch.${branch}.merge`, `refs/heads/${remoteBranch}`],
];
const exists = (repository: string, ref: string) => git(repository, ['show-ref', '--verify', '--quiet', ref]).then(() => true, () => false);
const isBranch = (repository: string, name: string) => exists(repository, `refs/heads/${name}`);
const isBranchName = (repository: string, name: string) => git(repository, ['check-ref-format', '--branch', name]).then((real) => real === name, () => false);

async function attempt(repository: string, command: string[]) {
  await git(repository, command).catch((error: unknown) => {
    throw refuse(`It did not work. ${error instanceof GitError ? error.reason : ''}`.trim());
  });
}
