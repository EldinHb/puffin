import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, copyFile, mkdtemp, rm, stat, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { ProblemError, type ResultItem, type Turn } from '../protocol/index.ts';
import { shellEnv } from './shell-env.ts';

const REFS = 'refs/puffin/checkpoints';
/** How long to wait between two looks at files that change, in milliseconds. A build or a formatter is often done by then. */
const PAUSES = [0, 50, 100, 200, 400, 800];

/** What git says when a file changed or went away while git read it. */
const CHANGED_MEANWHILE = /short read while indexing|file changed before we could read it|No such file or directory|Stale (NFS )?file handle|unable to (stat|index file)/i;

/** Settings that make git start programs of the repository, or do more than was asked. */
const QUIET: [string, string][] = [
  ['core.hooksPath', '/dev/null'],
  ['core.fsmonitor', 'false'],
  ['core.untrackedCache', 'false'],
  ['core.alternateRefsCommand', ''],
  ['maintenance.auto', 'false'],
  ['gc.auto', '0'],
  ['submodule.recurse', 'false'],
  ['diff.ignoreSubmodules', 'dirty'],
  // These would leave changes out, or stop on them.
  ['add.ignoreErrors', 'false'],
  ['core.safecrlf', 'false'],
  ['core.trustctime', 'true'],
  ['core.checkStat', 'default'],
];

/** What a person can be told about a fault. What git itself said may hold a password or a piece of a file. */
const REASONS: [RegExp, string][] = [
  [/not a git repository|must be run in a work tree/i, 'This is not a git repository.'],
  [/\.lock'?: File exists|Another git process/i, 'Another git command is busy in this repository.'],
  [/stale info|fetch first|non-fast-forward/i, 'The remote has other commits than this computer knows. Fetch them first.'],
  [/Authentication failed|could not read (Username|Password)|Permission denied \(|terminal prompts disabled/i, 'Git is not signed in to this remote.'],
  [/Could not resolve host|unable to access|Connection (refused|timed out)|Could not read from remote/i, 'The remote could not be reached.'],
  [/remote rejected|protected branch|hook declined/i, 'The remote refused it.'],
  [/transport '.*' not allowed/i, 'Puffin does not push to this kind of address.'],
  [/filter .* failed|external filter/i, 'A git filter of this project failed.'],
  [/does not have a commit checked out/i, 'A folder in this project is a git repository of its own, without commits.'],
  [/No space left/i, 'The disk is full.'],
  [/Permission denied|unable to (read|open|index)/i, 'Git could not read one of the files.'],
  [/is already (used by|checked out)/i, 'This branch is open in another worktree.'],
  [/dubious ownership/i, 'The repository belongs to another user.'],
];

export class GitError extends Error {
  readonly reason: string;
  readonly exitCode: number | null;
  /** Only because a file changed meanwhile, so trying again makes sense. */
  readonly isPassing: boolean;

  constructor(command: string, exitCode: number | null, stderr: string) {
    super(`git ${command} failed`);
    this.name = 'GitError';
    this.exitCode = exitCode;
    const known = REASONS.find(([pattern]) => pattern.test(stderr.replace(/unable to index file/gi, '')));
    this.isPassing = !known && CHANGED_MEANWHILE.test(stderr);
    this.reason = known?.[1] ?? (this.isPassing ? 'Files kept changing while git read them.' : `“git ${command}” failed.`);
  }
}

interface GitOptions {
  env?: Record<string, string>;
  input?: string;
  /** More settings for this one command. */
  settings?: [string, string][];
  timeout?: number;
  signal?: AbortSignal;
}

/**
 * Runs git with a small environment, and without hooks and the file watcher. Filters of the project
 * do run in commands that read files, because large files (LFS) need them; so only call those in a
 * folder the user trusts.
 */
export async function git(folder: string, args: string[], options: GitOptions = {}): Promise<string> {
  const reads = ['rev-parse', 'config', 'init', 'check-ref-format'].includes(args[0]!);
  const settings = [...QUIET, ...(reads ? [] : await hooksInSettings(folder)), ...(options.settings ?? [])];
  return run(folder, args, settings, options);
}

/** Newer git can also have hooks in its settings, which `core.hooksPath` does not turn off. */
async function hooksInSettings(folder: string): Promise<[string, string][]> {
  const names = await run(folder, ['config', '--name-only', '-z', '--get-regexp', '^hook\\.'], QUIET, {}).catch(() => '');
  const hooks = names.split('\0').filter(Boolean).map((name) => name.slice(0, name.lastIndexOf('.')));
  return [...new Set(hooks)].map((hook) => [`${hook}.enabled`, 'false']);
}

async function run(folder: string, args: string[], settings: [string, string][], { env, input, timeout, signal }: GitOptions): Promise<string> {
  const shell = await shellEnv();
  const kept = ['PATH', 'HOME', 'USER', 'LOGNAME', 'TMPDIR', 'XDG_CONFIG_HOME'].flatMap((name) => (shell[name] ? [[name, shell[name]]] : []));
  const given = settings.flatMap(([key, value], index) => [[`GIT_CONFIG_KEY_${index}`, key], [`GIT_CONFIG_VALUE_${index}`, value]]);
  return new Promise((done, fail) => {
    const child = execFile(
      'git',
      args,
      {
        cwd: folder,
        maxBuffer: 256 * 1024 * 1024,
        timeout,
        signal,
        env: {
          ...Object.fromEntries([...kept, ...given]) as Record<string, string>,
          GIT_CONFIG_COUNT: String(settings.length),
          LC_ALL: 'C',
          GIT_OPTIONAL_LOCKS: '0',
          GIT_TERMINAL_PROMPT: '0',
          GIT_NO_LAZY_FETCH: '1',
          GIT_NO_REPLACE_OBJECTS: '1',
          GIT_AUTHOR_NAME: 'Puffin',
          GIT_AUTHOR_EMAIL: 'puffin@localhost',
          GIT_COMMITTER_NAME: 'Puffin',
          GIT_COMMITTER_EMAIL: 'puffin@localhost',
          ...env,
        },
      },
      (error, stdout, stderr) => {
        // Only the line end that git adds: a name may itself end in a space or a line end.
        if (!error) done(stdout.endsWith('\n') ? stdout.slice(0, -1) : stdout);
        else fail(new GitError(args[0]!, typeof error.code === 'number' ? error.code : null, `${stderr}\n${args[0] === 'push' ? stdout : ''}`));
      },
    );
    child.stdin!.on('error', () => {}); // Git may stop before it read everything; its exit code tells.
    child.stdin!.end(input ?? '');
  });
}

/** The top of the worktree this folder is in. Throws a "no-git" problem when there is none. */
export async function repositoryOf(folder: string): Promise<string> {
  try {
    return await git(folder, ['rev-parse', '--show-toplevel']);
  } catch (error) {
    if (!(error instanceof GitError) || error.reason !== 'This is not a git repository.') throw error;
    throw new ProblemError(
      'no-git',
      'This folder is not in a git repository, so Puffin cannot keep checkpoints.',
      'Run `git init` in the folder to get them.',
    );
  }
}

export interface Capture {
  /** All files as they are now, staged or not. Ignored files are left out. */
  tree: string;
  /** What is staged. Null during a merge conflict. */
  staged: string | null;
  gaps: Turn['checkpointGaps'];
}

/** Looks at all files through a copy of the index, so the user's files, index and branch stay exactly as they are. */
export async function capture(repository: string): Promise<Capture> {
  const scratch = await mkdtemp(join(tmpdir(), 'puffin-index-'));
  try {
    const index = join(scratch, 'index');
    const env = { GIT_INDEX_FILE: index };
    const inCopy = (args: string[], input?: string) => git(repository, args, { env, input });
    const current = resolve(repository, await git(repository, ['rev-parse', '--git-path', 'index']));
    await copyIndex(current, index);

    const gaps: Capture['gaps'] = [];
    const conflicts = await inCopy(['ls-files', '--unmerged', '-z']);
    const staged = conflicts ? null : await inCopy(['write-tree']);
    if (conflicts) gaps.push('staged');
    await seeAllFiles(repository, inCopy);

    const { tree, isOneMoment } = await readFiles(inCopy);
    if (!isOneMoment) gaps.push('changing-files');
    if (await submodulesChanged(repository, inCopy)) gaps.push('submodules');
    return { tree, staged, gaps };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

type InCopy = (args: string[], input?: string) => Promise<string>;

/**
 * Git looks again at a file that is as new as the index, because it may have changed just after it was
 * added. A copy is newer, so it gets the time of the original; otherwise git would miss that change.
 */
async function copyIndex(from: string, to: string) {
  try {
    const { mtimeMs } = await stat(from);
    await copyFile(from, to);
    await utimes(to, Math.floor(mtimeMs / 1000), Math.floor(mtimeMs / 1000));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; // A new repository has no index yet.
  }
}

/**
 * Files can change while they are read. Two times the same means that this is one moment. When they
 * never stop changing, the tree has each file as it was at some moment, without those git could not read.
 */
async function readFiles(inCopy: InCopy): Promise<{ tree: string; isOneMoment: boolean }> {
  const add = (...options: string[]) => inCopy(['add', '--all', '--sparse', ...options, '--', ':/']);
  const unlessPassing = (error: unknown) => {
    if (!(error instanceof GitError) || !error.isPassing) throw error;
    return false;
  };
  let last = '';
  for (const pause of PAUSES) {
    if (pause) await sleep(pause);
    if ((await add().catch(unlessPassing)) === false) continue;
    const tree = await inCopy(['write-tree']);
    if (tree === last) return { tree, isOneMoment: true };
    last = tree;
  }
  await add('--ignore-errors').catch(unlessPassing);
  return { tree: await inCopy(['write-tree']), isOneMoment: false };
}

/** Git can be told to act as if a file did not change. For a checkpoint it has to look. */
async function seeAllFiles(repository: string, inCopy: InCopy) {
  const entries = (await inCopy(['ls-files', '-v', '-z'])).split('\0').filter(Boolean).map((line) => ({ mark: line[0]!, path: line.slice(2) }));
  const assumed = entries.filter(({ mark }) => mark !== mark.toUpperCase());
  if (assumed.length) await inCopy(['update-index', '--no-assume-unchanged', '-z', '--stdin'], assumed.map(({ path }) => `${path}\0`).join(''));
  const present = [];
  for (const { mark, path } of entries) {
    if (mark.toUpperCase() === 'S' && (await exists(join(repository, path)))) present.push(`${path}\0`);
  }
  if (present.length) await inCopy(['update-index', '--no-skip-worktree', '-z', '--stdin'], present.join(''));
}

/** A checkpoint holds which commit a submodule is at, not the changes inside it. */
async function submodulesChanged(repository: string, inCopy: InCopy): Promise<boolean> {
  const lines = (await inCopy(['ls-files', '--stage', '-z'])).split('\0');
  for (const line of lines) {
    if (!line.startsWith('160000 ')) continue;
    const submodule = join(repository, line.slice(line.indexOf('\t') + 1));
    if (!(await exists(join(submodule, '.git')))) continue;
    if (await git(submodule, ['status', '--porcelain', '-z'], { settings: [['diff.ignoreSubmodules', 'none']] })) return true;
  }
  return false;
}

/**
 * Keeps a capture as a hidden commit, which no branch or tag shows. What was staged hangs under it as
 * a commit of its own, its last parent. Returns the commit.
 */
export async function saveCheckpoint(repository: string, id: string, { tree, staged }: Capture): Promise<string> {
  const head = await git(repository, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']).catch(() => '');
  const parents = head ? ['-p', head] : [];
  if (staged) {
    parents.push('-p', await git(repository, ['commit-tree', staged, ...parents, '-m', 'Puffin checkpoint: what was staged']));
  }
  const commit = await git(repository, ['commit-tree', tree, ...parents, '-m', 'Puffin checkpoint']);
  // The empty last word means: only when there is no such ref yet.
  await git(repository, ['update-ref', '--no-deref', `${REFS}/${id}`, commit, '']);
  return commit;
}

/** Only when it still is the commit that we saved. A ref that points to a branch does not touch that branch. */
export async function deleteCheckpoint(repository: string, id: string, commit: string) {
  await git(repository, ['update-ref', '--no-deref', '-d', `${REFS}/${id}`, commit]);
}

/** What changed between two trees, with paths as seen from the folder. */
export async function changedFiles(repository: string, folder: string, before: string, after: string): Promise<ResultItem['files']> {
  if (before === after) return [];
  const output = await git(repository, ['diff-tree', '-r', '-z', '--numstat', '--no-renames', '--no-ext-diff', '--no-textconv', before, after]);
  return output
    .split('\0')
    .filter(Boolean)
    .map((line) => {
      const [added, removed, ...path] = line.split('\t');
      // Git shows "-" for the lines of a binary file.
      return { path: relative(folder, join(repository, path.join('\t'))), added: Number(added) || 0, removed: Number(removed) || 0 };
    });
}

const exists = (path: string) => access(path, constants.F_OK).then(() => true, () => false);
