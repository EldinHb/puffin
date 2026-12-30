import { AsyncLocalStorage } from 'node:async_hooks';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { accessSync, constants, lstatSync, realpathSync, statfsSync, statSync } from 'node:fs';
import { access, copyFile, mkdir, mkdtemp, open, readdir, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, delimiter, dirname, join, relative, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { disk } from '../platform/index.ts';
import { MB, ProblemError, visible, type ChangedFile, type Turn } from '../protocol/index.ts';
import { cloneFiles } from './clone.ts';
import { isInside, realPath } from './paths.ts';
import { Places } from './places.ts';
import { safePath, shellEnv } from './shell-env.ts';

const REFS = 'refs/puffin/checkpoints';
/** How long to wait between two looks at files that change, in milliseconds. A build or a formatter is often done by then. */
const PAUSES = [0, 50, 100, 200, 400, 800];

/** What git says when a file changed or went away while git read it. */
const CHANGED_MEANWHILE = /short read while indexing|file changed before we could read it|No such file or directory|Stale (NFS )?file handle|unable to (stat|index file)/i;

/** What git says of a repository or an object that is not there, or that something wrote rubbish in. */
const BROKEN = /not a git repository|must be run in a work tree|cannot use bare repository|not a valid (object|commit) name|is corrupt|bad config|unknown repository extension|unexpected line in/i;
const FAILED_TO_LOOK = /Permission denied|Too many open files|Cannot allocate memory|out of memory|Input\/output error|temporarily unavailable|Interrupted|timed out|Device not configured|Stale/i;
/** The system had no place for one more program, or for what this one needed. */
const HAD_NO_PLACE = /Too many open files|Cannot allocate memory|out of memory|temporarily unavailable|cannot fork/i;
/** Only a warning of git, which then leaves out what is in there. */
const CLOSED_FOLDER = /could not open directory '(.+?)\/?'/;

/** Settings that make git start programs of the repository, or do more than was asked. */
const QUIET: [string, string][] = [
  ['core.hooksPath', '/dev/null'],
  ['core.fsmonitor', 'false'],
  ['core.untrackedCache', 'false'],
  ['core.alternateRefsCommand', ''],
  ['maintenance.auto', 'false'],
  ['gc.auto', '0'],
  ['submodule.recurse', 'false'],
  // An ordinary folder can be made to look like a repository.
  ['safe.bareRepository', 'explicit'],
  // These would leave changes out, or stop on them.
  ['core.safecrlf', 'false'],
  ['core.trustctime', 'true'],
  ['core.checkStat', 'default'],
];

/** What a person can be told about a fault. What git itself said may hold a password or a piece of a file. */
export const LOCKED = 'Another git command is busy in this repository.';
const FULL = 'The disk is full.';
const UNREADABLE = 'Git could not read one of the files.';
const REASONS: [RegExp, string][] = [
  [/not a git repository|must be run in a work tree|cannot use bare repository/i, 'This is not a git repository.'],
  [/\.lock'?: File exists|Another git process|cannot lock ref .* but expected/i, LOCKED],
  [/stale info|fetch first|non-fast-forward/i, 'The remote has other commits than this computer knows. Fetch them first.'],
  [/Authentication failed|could not read (Username|Password)|Permission denied \(|terminal prompts disabled/i, 'Git is not signed in to this remote.'],
  [/unable to access '[^\n]*': Permission denied/i, UNREADABLE],
  [/Could not resolve host|unable to access|Connection (refused|timed out)|Could not read from remote/i, 'The remote could not be reached.'],
  [/remote rejected|protected branch|hook declined/i, 'The remote refused it.'],
  [/transport '.*' not allowed/i, 'Puffin does not push to this kind of address.'],
  [/filter .* failed|external filter/i, 'A git filter of this project failed.'],
  [/does not have a commit checked out/i, 'A folder in this project is a git repository of its own, without commits.'],
  [/No space left/i, FULL],
  // Git does not say why. Most often it is this.
  [/unable to (write|create|append)|write error|failed to write/i, 'Git could not write a file. The disk may be full.'],
  [/Permission denied|unable to (read|open|index)/i, UNREADABLE],
  [/is already (used by|checked out)/i, 'This branch is open in another worktree.'],
  [/dubious ownership/i, 'The repository belongs to another user.'],
];

const UNSURE = /may be full|could not read one/;
/** With less than this, in bytes, git can fail in any place. */
const LEAST_ROOM = 32 * MB;
function hasNoRoom(folder: string): boolean {
  try {
    return [folder, tmpdir()].some((one) => {
      const { bavail, bsize } = statfsSync(one);
      return bavail * bsize < LEAST_ROOM;
    });
  } catch {
    return false; // The folder is gone.
  }
}

export class GitError extends Error {
  readonly reason: string;
  readonly exitCode: number | null;
  /** Only because a file changed meanwhile, so trying again makes sense. */
  readonly isPassing: boolean;
  /** Git looked, and says that the repository or the object is not there or not whole. It did not just fail to look. */
  readonly isBroken: boolean;
  /** A folder that git could not open, as seen from the top. */
  readonly closed: string | null;
  /** Git gave no reason that Puffin knows, so it may only have been the moment, such as a program that was killed. */
  readonly isUnexplained: boolean;
  /** It did not start, was killed or got no place on the system. Then a failure says nothing about what was asked. */
  readonly hasNoAnswer: boolean;
  /** As the system says it, so that everyone who knows that one knows this one. */
  readonly code?: 'ENOSPC';

  constructor(
    command: string,
    exitCode: number | null,
    stderr: string,
    /** For a command that answers with its exit code too. It can hold names of files. */
    readonly output = '',
    /** Git often does not say that the disk is the reason. */
    isFull = false,
    /** Its own words. Only for the user who asked for this very command. */
    readonly said = '',
    /** How it ended, for the log. It holds no names. */
    readonly ending = exitCode === null ? 'did not end by itself' : `exit code ${exitCode}`,
  ) {
    super(`git ${command} failed`);
    this.name = 'GitError';
    this.exitCode = exitCode;
    const known = REASONS.find(([pattern]) => pattern.test(stderr.replace(/unable to index file/gi, '')));
    this.isPassing = !known && CHANGED_MEANWHILE.test(stderr);
    this.isBroken = BROKEN.test(stderr) && !FAILED_TO_LOOK.test(stderr);
    if (isFull && (!known || UNSURE.test(known[1]))) this.code = 'ENOSPC';
    if (known?.[1] === FULL) this.code = 'ENOSPC';
    this.closed = CLOSED_FOLDER.exec(stderr)?.[1] ?? null;
    this.hasNoAnswer = exitCode === null || HAD_NO_PLACE.test(stderr);
    this.isUnexplained = !known && !this.code && this.closed === null;
    this.reason = this.code ? FULL : this.closed !== null ? `The folder “${visible(this.closed)}” cannot be opened.` : known?.[1] ?? (this.isPassing ? 'Files kept changing while git read them.' : `“git ${command}” failed.`);
  }
}

/** For a question to which a failure is an answer too, such as “there is none”. When git gave no answer at all, it stays an error. */
export const orElse = <T>(value: T) => (error: unknown): T => {
  if (error instanceof GitError && error.hasNoAnswer) throw error;
  return value;
};
/** Git looked and says that there is none. When it could not look, that is no answer. */
export const nullIfNone = (error: unknown) => {
  if (error instanceof GitError && (error.exitCode === 1 || error.isBroken)) return null;
  throw error;
};

/** Commands that no hook goes with, so that there is nothing to turn off. */
const RUNS_NO_HOOK = new Set(['rev-parse', 'config', 'init', 'check-ref-format', 'ls-files', 'diff-tree', 'cat-file', 'merge-base', 'rev-list', 'commit-tree', 'for-each-ref', 'pack-objects', 'unpack-objects', 'index-pack']);
/** These two write as well, and then a hook can go with them. */
const onlyReads = ([command, ...args]: string[]) => (command === 'worktree' && args[0] === 'list') || (command === 'symbolic-ref' && args.filter((one) => !one.startsWith('-')).length === 1 && !args.includes('--delete') && !args.includes('-d'));

interface GitOptions {
  env?: Record<string, string>;
  input?: string | Buffer;
  /** More settings for this one command. */
  settings?: [string, string][];
  /** What turns off the hooks in the settings, when that is known already. */
  hooksOff?: [string, string][];
  timeout?: number;
  signal?: AbortSignal;
  /** The folder is itself a bare repository, one that Puffin made. */
  isOurs?: boolean;
  /** Everything it prints, for the content of a file. Otherwise the last line end goes. */
  isWhole?: boolean;
  /** Each character of the output is one byte. */
  isBytes?: boolean;
  /** Each piece of what it prints, as it comes. */
  onText?: (text: string) => void;
  /** A folder that git cannot open is an error, as a file is. */
  seesAll?: boolean;
}

/**
 * Runs git with a small environment, and without hooks and the file watcher. That is not enough for
 * a command that reads or writes the files of a project, because it runs filters: programs that the
 * settings of a repository name. Those commands only go through `withOwnSettings`.
 */
export async function git(folder: string, args: string[], options: GitOptions = {}): Promise<string> {
  const reads = RUNS_NO_HOOK.has(args[0]!) || onlyReads(args);
  const settings = [...QUIET, ...(reads ? [] : (options.hooksOff ?? (await hooksOff(folder, options)))), ...(options.settings ?? [])];
  return run(folder, args, settings, options);
}

/** Each event for which git, up to the version below, can start a hook. */
const HOOK_EVENTS = `applypatch-msg pre-applypatch post-applypatch pre-commit pre-merge-commit prepare-commit-msg commit-msg
  post-commit pre-rebase post-checkout post-merge pre-push pre-receive update proc-receive post-receive post-update
  reference-transaction push-to-checkout pre-auto-gc post-rewrite sendemail-validate fsmonitor-watchman p4-changelist
  p4-prepare-changelist p4-post-changelist p4-pre-submit post-index-change`.split(/\s+/);
/** The 56 of git 2.56. */
const NEWEST_KNOWN = 56;
const EVENTS_OFF = HOOK_EVENTS.map((event): [string, string] => [`hook.${event}.enabled`, 'false']);

/**
 * The program that `git` starts with this PATH, and a text that changes when another one takes its place, such as
 * after an upgrade. Null when there is none to see.
 */
function gitProgram(path: string): { file: string; id: string } | null {
  for (const folder of path.split(delimiter)) {
    try {
      const file = realpathSync(join(folder, 'git'));
      accessSync(file, constants.X_OK);
      const now = statSync(file);
      return { file, id: `${file} ${disk.idOf(now)} ${now.size} ${now.mtimeMs} ${now.ctimeMs}` };
    } catch {
      continue; // This folder has no git that can be started.
    }
  }
  return null;
}

/** Whether this program is git itself. A script, or a link to another program, can start another git in each folder. */
async function isGitItself(file: string): Promise<boolean> {
  if (basename(file) !== 'git') return false;
  const handle = await open(file);
  try {
    const { buffer } = await handle.read(Buffer.alloc(2), 0, 2, 0);
    return buffer.toString() !== '#!';
  } finally {
    await handle.close();
  }
}

/** Whether this git is one whose events are known, and really keeps a hook off when its event is off. */
async function canTurnOffEvents(file: string): Promise<boolean> {
  if (!(await isGitItself(file))) return false;
  const [, major, minor] = /^git version (\d+)\.(\d+)/.exec(await run(tmpdir(), ['version'], QUIET, {})) ?? [];
  if (major !== '2' || Number(minor) > NEWEST_KNOWN) return false;
  // A hook that always fails, under a name that no settings can know beforehand.
  const probe = `hook.puffin-${randomUUID()}`;
  const settings: [string, string][] = [...QUIET, [`${probe}.command`, 'false'], [`${probe}.event`, 'reference-transaction'], ...EVENTS_OFF];
  return run(tmpdir(), ['hook', 'run', '--ignore-missing', 'reference-transaction'], settings, {}).then(() => true, orElse(false));
}

/** What was found out about one git program. */
let eventsCanBeOff: { id: string; answer: Promise<boolean> } | undefined;

/**
 * Newer git can also have hooks in its settings, which `core.hooksPath` does not turn off. Git can turn off all of an
 * event, and then nothing has to be looked up and no hook can come between a look and the command. That is only done
 * when it is sure of the git that will run (`canTurnOffEvents`). Else the names of the hooks are looked up before
 * each command.
 */
async function hooksOff(folder: string, options: GitOptions): Promise<[string, string][]> {
  const program = gitProgram(options.env?.PATH ?? safePath((await shellEnv()).PATH));
  if (!program) return hooksInSettings(folder, options);
  if (eventsCanBeOff?.id !== program.id) eventsCanBeOff = { id: program.id, answer: canTurnOffEvents(program.file) };
  const known = eventsCanBeOff;
  const isSure = await known.answer.catch(() => {
    if (eventsCanBeOff === known) eventsCanBeOff = undefined; // Git gave no answer, so it is asked again the next time.
    return false;
  });
  return isSure ? EVENTS_OFF : hooksInSettings(folder, options);
}

async function hooksInSettings(folder: string, { env, isOurs, settings = [] }: GitOptions): Promise<[string, string][]> {
  const names = await run(folder, ['config', '--name-only', '-z', '--get-regexp', '^hook\\.'], [...QUIET, ...settings], { env, isOurs }).catch(orElse(''));
  const hooks = names.split('\0').filter(Boolean).map((name) => name.slice(0, name.lastIndexOf('.')));
  return [...new Set(hooks)].map((hook) => [`${hook}.enabled`, 'false']);
}

/**
 * How many run at the same time, for all chats together. Many places ask one thing for each file, and a system
 * that has to start thousands of programs at once refuses to start any, also those of the user. What waits for
 * another computer has places of its own, so that it never keeps an Accept or a look waiting.
 */
const HERE = new Places(24);
const OVER_THE_NETWORK = new Places(6);
const placesFor = ([command, action]: string[]) =>
  ['push', 'fetch', 'pull', 'clone', 'ls-remote'].includes(command!) || (command === 'lfs' && ['push', 'fetch', 'pull'].includes(action!)) ? OVER_THE_NETWORK : HERE;

async function run(folder: string, args: string[], settings: [string, string][], { env, input, timeout, signal, isOurs, isWhole, isBytes, onText, seesAll }: GitOptions): Promise<string> {
  const caller = new Error(); // When git ends, the stack no longer says who asked.
  const shell = await shellEnv();
  const kept = ['HOME', 'USER', 'LOGNAME', 'TMPDIR', 'XDG_CONFIG_HOME'].flatMap((name) => (shell[name] ? [[name, shell[name]]] : []));
  const given = settings.flatMap(([key, value], index) => [[`GIT_CONFIG_KEY_${index}`, key], [`GIT_CONFIG_VALUE_${index}`, value]]);
  const began = Date.now();
  const leave = await placesFor(args).take({ signal, timeout }).catch((error: Error) => {
    throw new GitError(args[0]!, null, '', '', false, '', error.message);
  });
  // The time that it may take began when it was asked for.
  const left = timeout && Math.max(1, timeout - (Date.now() - began));
  return new Promise<string>((done, fail) => {
    const child = execFile(
      'git',
      args,
      {
        cwd: folder,
        maxBuffer: 256 * 1024 * 1024,
        encoding: isBytes ? 'latin1' : 'utf8',
        timeout: left,
        signal,
        env: {
          ...Object.fromEntries([...kept, ...given]) as Record<string, string>,
          PATH: safePath(shell.PATH),
          ...(isOurs && { GIT_DIR: folder }),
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
        if (!error && seesAll && CLOSED_FOLDER.test(stderr)) fail(new GitError(args[0]!, 0, stderr, stdout));
        else if (!error) done(!isWhole && stdout.endsWith('\n') ? stdout.slice(0, -1) : stdout);
        else {
          const ending = [`exit code ${error.code ?? 'none'}`, ...(error.signal ? [error.signal] : [])].join(', ');
          const end = () => {
            const failure = new GitError(args[0]!, typeof error.code === 'number' ? error.code : null, `${stderr}\n${args[0] === 'push' ? stdout : ''}`, stdout, hasNoRoom(folder), stderr, ending);
            failure.stack = `${failure.name}: ${failure.message}\n${caller.stack!.split('\n').slice(1).join('\n')}`;
            fail(failure);
          };
          // After a stop it can still be writing for a moment.
          if (signal?.aborted && child.pid !== undefined && child.exitCode === null && child.signalCode === null) child.once('exit', end);
          else end();
        }
      },
    );
    if (onText) child.stdout!.on('data', onText);
    child.stdin!.on('error', () => {}); // Git may stop before it read everything; its exit code tells.
    child.stdin!.end(input ?? '');
  }).finally(leave);
}

const operation = new AsyncLocalStorage<{ told: Map<string, Promise<unknown>>; isOver: boolean }>();

/**
 * Work that the user or a turn asked for as one thing, such as an Accept. In it a question whose answer stays the
 * same is asked once: where a repository is, where git keeps a worktree, and what a commit holds (`once`). Never a
 * question that settles whether something may be written now: those ask git each time.
 */
export async function asOneOperation<T>(work: () => Promise<T>): Promise<T> {
  if (operation.getStore()?.isOver === false) return work();
  const mine = { told: new Map<string, Promise<unknown>>(), isOver: false };
  try {
    return await operation.run(mine, work);
  } finally {
    mine.isOver = true; // What it started and did not wait for asks again.
  }
}

/** The answer that the operation already has to this question, or else asks it. An error is not kept. */
export function once<T>(question: string, ask: () => Promise<T>): Promise<T> {
  const one = operation.getStore();
  if (!one || one.isOver) return ask();
  let told = one.told.get(question) as Promise<T> | undefined;
  if (!told) {
    told = ask();
    one.told.set(question, told);
    told.catch(() => one.told.delete(question));
  }
  return told;
}

/** The top of the worktree this folder is in. Throws a "no-git" problem when there is none. */
export const repositoryOf = (folder: string): Promise<string> => once(`top ${folder}`, () => topOf(folder));

async function topOf(folder: string): Promise<string> {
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

/** False right after `git init`. */
export const hasCommits = (repository: string) => git(repository, ['rev-parse', '--verify', '--quiet', 'HEAD']).then(() => true, () => false);

export interface Capture {
  /** All files as they are now, staged or not. Ignored files are left out. */
  tree: string;
  /** What is staged. Null during a merge conflict. */
  staged: string | null;
  gaps: Turn['checkpointGaps'][number]['what'][];
}

/** Looks at all files through a copy of the index, so the user's files, index and branch stay exactly as they are. */
export async function capture(repository: string): Promise<Capture> {
  return withOwnSettings(repository, { filters: true }, async (inCopy) => {
    const gaps: Capture['gaps'] = [];
    const conflicts = await inCopy(['ls-files', '--unmerged', '-z']);
    const staged = conflicts ? null : await inCopy(['write-tree', '--missing-ok']);
    if (conflicts) gaps.push('staged');
    await seeAllFiles(repository, inCopy);
    const { tree, isOneMoment, hasEmptyRepository } = await readFiles(repository, inCopy);
    if (!isOneMoment) gaps.push('changing-files');
    if (hasEmptyRepository || (await submodulesChanged(repository, inCopy))) gaps.push('submodules');
    return { tree, staged, gaps };
  });
}

/** Settings of a repository that only say how files are read. No other one counts, so none can start a program. */
const ABOUT_FILES = new Set(
  `core.autocrlf core.eol core.ignorecase core.precomposeunicode core.symlinks core.filemode core.excludesfile core.attributesfile
  core.bigfilethreshold core.sparsecheckout core.sparsecheckoutcone index.sparse`.split(/\s+/),
);
/** What `git lfs install` writes. The only filter that a repository itself can turn on, and always in these words. */
const LFS_FILTER = '[filter "lfs"]\n\tclean = git-lfs clean -- %f\n\tsmudge = git-lfs smudge -- %f\n\tprocess = git-lfs filter-process\n\trequired = true\n';
const LFS_WORDS = /^(git-lfs|git lfs) (clean|smudge|filter-process)( --skip)?( -- %f)?$/;

export interface Setting {
  /** "system", "global", "local", "worktree" or "command". */
  scope: string;
  name: string;
  value: string;
  /** False for one that is only named, which means yes. */
  hasValue: boolean;
}

const isOfRepository = ({ scope }: Pick<Setting, 'scope'>) => scope === 'local' || scope === 'worktree';

export async function settingsOf(repository: string): Promise<Setting[]> {
  const parts = (await git(repository, ['config', '--includes', '--show-scope', '-z', '--list'])).split('\0');
  return parts.flatMap((scope, index) => {
    const [name, ...value] = (parts[index + 1] ?? '').split('\n');
    return index % 2 === 0 && name ? [{ scope, name, value: value.join('\n'), hasValue: value.length > 0 }] : [];
  });
}

/** The files that the settings of a repository are in, also those they include and that are not there yet. */
export async function settingsFilesOf(repository: string): Promise<string[]> {
  const parts = (await git(repository, ['config', '--includes', '--show-scope', '--show-origin', '-z', '--list'])).split('\0');
  const files = new Set<string>();
  for (let at = 0; at + 2 < parts.length; at += 3) {
    const [scope, origin, setting] = parts.slice(at, at + 3) as [string, string, string];
    if (!isOfRepository({ scope }) || !origin.startsWith('file:')) continue;
    const file = resolve(repository, origin.slice('file:'.length));
    files.add(file);
    const included = /^include(?:if\..*)?\.path\n([^]+)$/.exec(setting)?.[1];
    if (included) files.add(resolve(dirname(file), included.replace(/^~(?=\/)/, homedir())));
  }
  return [...files];
}

/** True when the settings of the repository itself name a filter that Puffin does not run. */
export const hasOwnFilters = (settings: Setting[]) =>
  settings.some((one) => isOfRepository(one) && /^filter\..*\.(clean|smudge|process)$/.test(one.name) && !(one.name.startsWith('filter.lfs.') && LFS_WORDS.test(one.value)));

/** The real paths of git's folders, asked at once because everything here wants them. `top` is null in a bare repository. */
export async function gitFoldersOf(folder: string): Promise<{ format: string; own: string; common: string; top: string | null }> {
  const ask = (...args: string[]) => git(folder, ['rev-parse', ...args]);
  const lines = (await ask('--show-object-format', '--absolute-git-dir', '--git-common-dir', '--show-toplevel').catch(() => '')).split('\n');
  // A name can have more than one line, and then nobody knows which is which.
  const [format, own, common, top] = lines.length === 4 ? lines : await Promise.all([ask('--show-object-format'), ask('--absolute-git-dir'), ask('--git-common-dir'), ask('--show-toplevel').catch(nullIfNone)]);
  return { format: format, own: realPath(own), common: realPath(resolve(folder, common)), top: top ? realPath(top) : null };
}

const emptyConfigs = new Map<string, Promise<string>>();
/** What git writes in the settings of a new repository on the disk for passing files. That stays the same, so it is asked once. */
function emptyConfig(format: string): Promise<string> {
  const known = emptyConfigs.get(format);
  if (known) return known;
  const made = (async () => {
    const folder = await mkdtemp(join(tmpdir(), 'puffin-index-'));
    try {
      await git(folder, ['init', '--quiet', '--bare', '--template=', `--object-format=${format}`, folder], { env: { GIT_DEFAULT_REF_FORMAT: 'files' } });
      return await readFile(join(folder, 'config'), 'utf8');
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  })();
  emptyConfigs.set(format, made);
  made.catch(() => emptyConfigs.delete(format));
  return made;
}

/**
 * Lets git work on the files of a repository without reading its settings. An agent can write those
 * in a nested repository, or in a file that they include, and they can name any program. So git gets
 * a folder of its own with a copy of the index and the few settings above. The user's own settings
 * do count. Without `filters` no filter of the repository runs, not even that of LFS.
 */
export async function withOwnSettings<T>(worktree: string, { filters, isReadOnly = false }: { filters: boolean; isReadOnly?: boolean }, work: (run: InCopy, index: string) => Promise<T>): Promise<T> {
  const [{ format, own, common }, settings] = await Promise.all([once(`folders ${worktree}`, () => gitFoldersOf(worktree)), settingsOf(worktree)]);
  const scratch = await mkdtemp(join(tmpdir(), 'puffin-index-'));
  try {
    const config = await emptyConfig(format);
    const lines = settings.filter((one) => isOfRepository(one) && ABOUT_FILES.has(one.name)).map(({ name, value }) => `[${name.split('.')[0]}]\n\t${name.split('.')[1]} = ${quoted(value)}\n`);
    // Git set this for the disk of the scratch folder.
    const capitals = settings.findLast(({ name }) => name === 'core.ignorecase');
    const ignoresCase = quoted(!capitals ? 'false' : capitals.hasValue ? capitals.value : 'true');
    const wantsLfs = filters && settings.some(({ name }) => /^filter\.lfs\.(clean|process)$/.test(name));
    if (wantsLfs) lines.push(LFS_FILTER, `[lfs]\n\tstorage = ${quoted(lfsStorage(worktree, common, settings))}\n\tskipdownloaderrors = true\n`);
    await Promise.all(['objects', 'refs', 'info'].map((name) => mkdir(join(scratch, name))));
    await writeFile(join(scratch, 'HEAD'), 'ref: refs/heads/main\n');
    await writeFile(join(scratch, 'config'), `${config}[core]\n\tbare = false\n\tignorecase = ${ignoresCase}\n${lines.join('')}`);
    const index = join(scratch, 'index');
    const shared = (await readdir(own)).filter((name) => name.startsWith('sharedindex.'));
    const copied = await Promise.allSettled([
      copyIndex(join(own, 'index'), index),
      ...shared.map((name) => copyFile(join(own, name), join(scratch, name))),
      copyFile(join(common, 'shallow'), join(scratch, 'shallow')).catch(ifMissing), // Or its oldest commits seem to be broken.
      ...[join(common, 'info/exclude'), join(common, 'info/attributes'), join(own, 'info/sparse-checkout')].map((from) => copyFile(from, join(scratch, 'info', relative(dirname(from), from))).catch(ifMissing)),
    ]);
    // After all of them, or one would still write here while the folder goes.
    for (const one of copied) if (one.status === 'rejected') throw one.reason;
    const objects = join(common, 'objects');
    const env = {
      GIT_DIR: scratch,
      GIT_WORK_TREE: worktree,
      GIT_INDEX_FILE: index,
      ...(isReadOnly ? { GIT_ALTERNATE_OBJECT_DIRECTORIES: JSON.stringify(objects) } : { GIT_OBJECT_DIRECTORY: objects }),
    };
    // Only the user's own settings can have hooks here, and those stay the same for this short time.
    const off = await hooksOff(worktree, { env });
    return await work((args, input, more) => git(worktree, args, { ...more, env: { ...env, ...more?.env }, input, hooksOff: off }), index);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/** Where git-lfs keeps the large files of a repository. It does not decide that itself for a place outside it. */
export function lfsStorage(worktree: string, common: string, settings: Setting[]): string {
  const set = settings.findLast(({ name }) => name === 'lfs.storage');
  if (set && !isOfRepository(set)) return resolve(common, set.value);
  const path = realPath(resolve(common, set?.value || 'lfs'));
  if (!isInside(realPath(common), path) && !isInside(realPath(worktree), path)) throw new ProblemError('invalid', 'The large files (LFS) of this repository are kept outside it, and Puffin does not write there.');
  return path;
}

export interface Uncommitted {
  changed: string[];
  ignored: string[];
}

/**
 * What is not committed in another worktree or repository, looked at without running anything of it.
 * Null when that cannot be known. A file with a filter can count as changed when it is not.
 */
export async function uncommittedIn(worktree: string): Promise<Uncommitted | null> {
  try {
    // Without a repository of its own git would look at the one around it.
    if (!lstatSync(join(worktree, '.git'), { throwIfNoEntry: false }) || realPath(await git(worktree, ['rev-parse', '--show-toplevel'])) !== realPath(worktree)) return null;
    const head = await git(worktree, ['rev-parse', '--verify', '--quiet', 'HEAD^{tree}']).catch(orElse(null));
    return await withOwnSettings(worktree, { filters: false, isReadOnly: true }, async (run) => {
      const list = async (...args: string[]) => (await run(args)).split('\0').filter(Boolean);
      await seeAllFiles(worktree, run);
      const files = await list('ls-files', '-z', '--modified', '--deleted', '--others', '--exclude-standard');
      const staged = head ? await list('diff-index', '--cached', '--name-only', '-z', '--no-ext-diff', '--no-textconv', '--ignore-submodules=dirty', head) : await list('ls-files', '-z');
      const ignored = await list('ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory');
      return { changed: [...new Set([...staged, ...files])], ignored };
    });
  } catch {
    return null;
  }
}

/** A tree without what changed in submodules since `base`: Accept cannot bring that along. */
export async function withoutSubmodules(repository: string, tree: string, base: string): Promise<{ tree: string; hadSome: boolean }> {
  const parts = (await git(repository, ['diff-tree', '-r', '-z', '--raw', '--no-abbrev', '--no-renames', '--no-ext-diff', base, tree])).split('\0').filter(Boolean);
  const lines = parts.flatMap((about, index) => {
    const [oldMode, mode, oldOid] = about.slice(1).split(' ');
    if (index % 2 || (oldMode !== '160000' && mode !== '160000')) return [];
    return [`${/^0+$/.test(oldMode!) ? '0' : oldMode} ${oldOid}\t${parts[index + 1]}\0`];
  });
  if (!lines.length) return { tree, hadSome: false };
  return withOwnSettings(repository, { filters: false }, async (run) => {
    await run(['read-tree', '--reset', tree]);
    await run(['update-index', '-z', '--index-info'], lines.join(''));
    return { tree: await run(['write-tree', '--missing-ok']), hadSome: true };
  });
}

/**
 * Gives a copy the files of `tree`, whatever is in it now, and puts its own branch at `head`. Files
 * that git ignores stay, unless the tree has one in that place. Only for a copy that Puffin made.
 */
export async function putWorktree(top: string, { branch, head, tree }: { branch: string; head: string; tree: string }) {
  const own = await git(top, ['rev-parse', '--absolute-git-dir']);
  const made = join(own, `puffin-index-${randomUUID()}`); // An agent cannot have put a link there.
  await withOwnSettings(top, { filters: true }, async (run, index) => {
    if (await run(['ls-files', '--unmerged', '-z'])) await run(['read-tree', '--reset', head]);
    await seeAllFiles(top, run);
    await readFiles(top, run); // Now git knows every file that is there, and removes what the tree does not have.
    await run(['read-tree', '--reset', '-u', tree]);
    await putNamesBack(top, run);
    await run(['read-tree', '--reset', head]);
    await run(['update-index', '-q', '--refresh']).catch(() => {}); // It fails when the tree differs from the commit.
    await copyFile(index, made, constants.COPYFILE_EXCL);
  });
  // What the agent was in the middle of, such as a merge, is over.
  for (const name of ['MERGE_HEAD', 'MERGE_MSG', 'MERGE_MODE', 'AUTO_MERGE', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'REBASE_HEAD', 'SQUASH_MSG', 'BISECT_START', 'rebase-merge', 'rebase-apply', 'sequencer', 'index.lock']) {
    await rm(join(own, name), { recursive: true, force: true });
  }
  await git(top, ['update-ref', '-m', 'puffin', `refs/heads/${branch}`, head]);
  await git(top, ['symbolic-ref', 'HEAD', `refs/heads/${branch}`]);
  await rename(made, join(own, 'index'));
}

/** Files of the user that are exactly what this commit has. They can be shared, and git writes only the others. */
async function sameAs(repository: string, commit: string): Promise<string[]> {
  return withOwnSettings(repository, { filters: false, isReadOnly: true }, async (run) => {
    const [changed, listed, wanted] = await Promise.all([['diff-files', '--name-only', '-z', '--ignore-submodules=all'], ['ls-files', '-v', '--stage', '-z'], ['ls-tree', '-r', '-z', commit]].map(async (args) => (await run(args)).split('\0').filter(Boolean)));
    const isChanged = new Set(changed);
    const inCommit = new Set(wanted!.map((line) => line.replace(/^(\d+) \w+ /, '$1 ')));
    return listed!.flatMap((line) => {
      const [, entry, path] = /^H (100\d{3} \w+) 0\t([^]*)$/.exec(line) ?? [];
      return path !== undefined && !isChanged.has(path) && inCommit.has(`${entry}\t${path}`) ? [path] : [];
    });
  });
}

async function shareFiles(repository: string, worktree: string, paths: string[], signal?: AbortSignal) {
  const folders = new Map<string, string[]>();
  for (const path of paths) folders.set(dirname(path), [...(folders.get(dirname(path)) ?? []), join(repository, path)]);
  await Promise.all([...folders.keys()].map((folder) => mkdir(join(worktree, folder), { recursive: true })));
  await cloneFiles(worktree, [...folders].map(([folder, from]) => ({ from, to: join(worktree, folder) })), signal);
}

/** Writes the files of a new copy, which has none yet, with those that the user has too shared on the disk. */
export async function fillWorktree(worktree: string, repository: string, signal?: AbortSignal) {
  const commit = await git(worktree, ['rev-parse', '--verify', 'HEAD^{commit}']);
  const own = await git(worktree, ['rev-parse', '--absolute-git-dir']);
  await shareFiles(repository, worktree, await sameAs(repository, commit), signal);
  await withOwnSettings(worktree, { filters: true }, async (run, index) => {
    await run(['read-tree', '--reset', commit]);
    // It fails when there are others left. Git reads each file, so one that changed meanwhile is written again.
    await run(['update-index', '-q', '--refresh'], undefined, { signal }).catch(() => signal?.throwIfAborted());
    await run(['read-tree', '--reset', '-u', commit], undefined, { signal });
    await copyFile(index, join(own, 'index'), constants.COPYFILE_EXCL);
  });
}

/** Git in a repository, with settings that Puffin wrote and a copy of the index. */
export type InCopy = (args: string[], input?: string, more?: Pick<GitOptions, 'env' | 'settings' | 'timeout' | 'signal' | 'isWhole' | 'seesAll'>) => Promise<string>;

/**
 * Git looks again at a file that is as new as the index, because it may have changed just after it was
 * added. A copy is newer, so it gets the time of the original; otherwise git would miss that change.
 */
export async function copyIndex(from: string, to: string) {
  try {
    const { mtimeMs } = await stat(from);
    await copyFile(from, to);
    await utimes(to, Math.floor(mtimeMs / 1000), Math.floor(mtimeMs / 1000));
  } catch (error) {
    ifMissing(error); // A new repository has no index yet.
  }
}

function ifMissing(error: unknown) {
  if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
}

export const quoted = (value: string) => `"${value.replace(/[\\"]/g, '\\$&').replace(/\n/g, '\\n')}"`;

/**
 * Files can change while they are read. Two times the same means that this is one moment. When they
 * never stop changing, the tree has each file as it was at some moment, without those git could not read.
 */
export async function readFiles(repository: string, inCopy: InCopy): Promise<{ tree: string; isOneMoment: boolean; hasEmptyRepository: boolean }> {
  let last = '';
  let hasEmptyRepository = false;
  const listed: Listed = new Map();
  // Not with `git add`: that looks inside nested repositories, with their settings.
  const add = async (canSkip = false) => {
    const listing = await inCopy(['ls-files', '-z', '-t', '--cached', '--others', '--exclude-standard'], undefined, { seesAll: true }).catch((error: unknown) => {
      if (canSkip && error instanceof GitError && error.isPassing && error.exitCode === 0) return error.output;
      throw error;
    });
    // Each name has a letter before it: "?" for a file that git does not have yet.
    const [known, others]: [string[], string[]] = [[], []];
    for (const line of listing.split('\0').filter(Boolean)) (line.startsWith('? ') ? others : known).push(line.slice(2));
    // A file that is a folder with new files now.
    const folders = new Set<string>();
    for (const name of others) for (let up = dirname(name); up !== '.' && !folders.has(up); up = dirname(up)) folders.add(up);
    const renamed = await namesOnDisk(repository, known, inCopy, listed);
    if (renamed.size) {
      await inCopy(['update-index', '--force-remove', '-z', '--stdin'], asInput([...renamed.keys()]));
      for (const [index, path] of known.entries()) known[index] = renamed.get(path) ?? path;
    }
    const names = new Set([...known, ...others]);
    const paths: string[] = [];
    hasEmptyRepository = false;
    for (const name of names) {
      if (!name.endsWith('/')) paths.push(name);
      else if (await hasCommit(join(repository, name))) paths.push(name.slice(0, -1));
      else hasEmptyRepository = true;
    }
    const isBehindLink = linksIn(repository);
    const isGone = (path: string) => folders.has(path) || isBehindLink(path);
    const [gone, there] = [paths.filter(isGone), paths.filter((path) => !isGone(path))];
    if (gone.length) await inCopy(['update-index', '--force-remove', '-z', '--stdin'], asInput(gone));
    await addPaths(inCopy, there, canSkip);
  };
  for (const pause of PAUSES) {
    if (pause) await sleep(pause);
    try {
      await add();
    } catch (error) {
      if (error instanceof GitError && error.isPassing) continue;
      throw error;
    }
    const tree = await inCopy(['write-tree', '--missing-ok']);
    if (tree === last) return { tree, isOneMoment: true, hasEmptyRepository };
    last = tree;
  }
  await add(true);
  return { tree: await inCopy(['write-tree', '--missing-ok']), isOneMoment: false, hasEmptyRepository };
}

/** Judged by the disk itself, because the setting of git can come from another one. */
function ignoresCapitals(repository: string): boolean {
  const [own, other] = ['.git', '.GIT'].map((name) => lstatSync(join(repository, name), { throwIfNoEntry: false }));
  return own !== undefined && other !== undefined && disk.idOf(own) === disk.idOf(other);
}

/** The same for two names that can be of one file, where capitals and accents do not count. */
export const inOneCase = (name: string) => name.normalize().toLowerCase();

/** What was in a folder, by each way to write a name. It holds for as long as the folder has the same time. */
export type Listed = Map<string, { changedAt: number | undefined; isSure: boolean; names: Map<string, string> }>;
/** On some disks a clock ticks only once in two seconds, and a change in the same tick would not show. */
const TICK = 2000;

export async function listFolder(folder: string, listed: Listed): Promise<Map<string, string>> {
  const readAt = Date.now();
  const changedAt = await stat(folder).then((one) => one.mtimeMs, () => undefined);
  const last = listed.get(folder);
  if (last?.isSure && last.changedAt === changedAt) return last.names;
  const there = changedAt === undefined ? [] : await readdir(folder).catch(() => []);
  const names = new Map(there.map((name) => [inOneCase(name), name]));
  for (const name of there) names.set(name.normalize(), name);
  listed.set(folder, { changedAt, isSure: changedAt !== undefined && changedAt < readAt - TICK, names });
  return names;
}

/**
 * Files that got other capitals, by the name that git has. Where capitals do not count, git itself does not
 * see that. A name on the disk that git has too, in another path, says nothing: there both are one folder.
 */
async function namesOnDisk(repository: string, known: string[], inCopy: InCopy, listed: Listed = new Map()): Promise<Map<string, string>> {
  if (!ignoresCapitals(repository)) return new Map();
  const tracked = new Set(known);
  for (const path of known) for (let up = dirname(path); up !== '.' && !tracked.has(up); up = dirname(up)) tracked.add(up);
  const levels: string[][] = [];
  for (const path of tracked) (levels[path.split('/').length] ??= []).push(path);
  const now = new Map<string, string>([['.', '.']]);
  let keepsAccents: Promise<boolean> | undefined;
  for (const level of levels) {
    if (!level) continue;
    const folders = [...new Set(level.map((path) => dirname(path)))];
    const lists = new Map(await Promise.all(folders.map(async (folder) => [folder, await listFolder(join(repository, now.get(folder)!), listed)] as const)));
    for (const path of level) {
      const [folder, name] = [dirname(path), basename(path)];
      const names = lists.get(folder)!;
      let found = names.get(name.normalize()) ?? names.get(inOneCase(name)) ?? name;
      if (found.normalize() === name.normalize() || [found, found.normalize()].some((one) => tracked.has(join(folder, one)))) found = name;
      // As git itself writes a name from the disk.
      else if (found !== found.normalize() && !(await (keepsAccents ??= inCopy(['config', '--type=bool', 'core.precomposeUnicode']).then((value) => value !== 'true', () => true)))) found = found.normalize();
      now.set(path, join(now.get(folder)!, found));
    }
  }
  return new Map(known.flatMap((path) => (now.get(path) === path ? [] : [[path, now.get(path)!]])));
}

/** Git writes in a folder that is there under a name with other capitals, and leaves it that name. */
async function putNamesBack(top: string, inCopy: InCopy) {
  const known = (await inCopy(['ls-files', '-z'])).split('\0').filter(Boolean);
  const done = new Set<string>();
  for (const [path, now] of await namesOnDisk(top, known, inCopy)) {
    const [names, others] = [path.split('/'), now.split('/')];
    for (const [index, name] of names.entries()) {
      const place = join(top, ...names.slice(0, index + 1));
      if (name === others[index] || done.has(place)) continue;
      done.add(place);
      const from = join(dirname(place), others[index]!);
      const [one, other] = [from, place].map((at) => lstatSync(at, { throwIfNoEntry: false }));
      if (one && other && disk.idOf(one) === disk.idOf(other)) await rename(from, place);
    }
  }
}

/** All at once. When one cannot be read and may be skipped, it looks for that one by halves. */
async function addPaths(inCopy: InCopy, paths: string[], canSkip: boolean) {
  if (!paths.length) return;
  try {
    await inCopy(['update-index', '--add', '--remove', '--replace', '--ignore-skip-worktree-entries', '-z', '--stdin'], asInput(paths));
  } catch (error) {
    if (!canSkip || !(error instanceof GitError) || !error.isPassing) throw error;
    if (paths.length === 1) return;
    const half = Math.ceil(paths.length / 2);
    await addPaths(inCopy, paths.slice(0, half), canSkip);
    await addPaths(inCopy, paths.slice(half), canSkip);
  }
}

export const asInput = (paths: string[]) => paths.map((path) => `${path}\0`).join('');

/** Tells whether a file is behind a link to a folder. Then git does not have that file any more. */
function linksIn(repository: string) {
  const known = new Map<string, boolean>([['.', false]]);
  const isBehind = (path: string): boolean => {
    const folder = dirname(path);
    let found = known.get(folder);
    if (found === undefined) {
      found = isBehind(folder) || (lstatSync(join(repository, folder), { throwIfNoEntry: false })?.isSymbolicLink() ?? false);
      known.set(folder, found);
    }
    return found;
  };
  return isBehind;
}

const hasCommit = (folder: string) =>
  git(folder, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']).then(() => true, () => false);

/** Git can be told to act as if a file did not change. For a checkpoint it has to look. */
export async function seeAllFiles(repository: string, inCopy: InCopy) {
  const entries = (await inCopy(['ls-files', '-v', '-z'])).split('\0').filter(Boolean).map((line) => ({ mark: line[0]!, path: line.slice(2) }));
  const assumed = entries.filter(({ mark }) => mark !== mark.toUpperCase());
  if (assumed.length) await inCopy(['update-index', '--no-assume-unchanged', '-z', '--stdin'], asInput(assumed.map(({ path }) => path)));
  const present = [];
  for (const { mark, path } of entries) {
    if (mark.toUpperCase() === 'S' && (await exists(join(repository, path)))) present.push(`${path}\0`);
  }
  if (present.length) await inCopy(['update-index', '--no-skip-worktree', '-z', '--stdin'], present.join(''));
}

/** A checkpoint holds which commit a submodule is at, not the changes inside it. True also when that cannot be known. */
async function submodulesChanged(repository: string, inCopy: InCopy, depth = 0): Promise<boolean> {
  const lines = (await inCopy(['ls-files', '--stage', '-z'])).split('\0');
  for (const line of lines) {
    if (!line.startsWith('160000 ')) continue;
    const submodule = join(repository, line.slice(line.indexOf('\t') + 1));
    if (!(await exists(join(submodule, '.git')))) continue;
    const found = await uncommittedIn(submodule);
    if (!found || found.changed.length) return true;
    if (depth > 5 || (await submodulesChanged(submodule, (args) => git(submodule, args), depth + 1))) return true;
  }
  return false;
}

/**
 * Keeps a capture as a hidden commit, which no branch or tag shows. What was staged hangs under it as
 * a commit of its own, its last parent. Returns the commit.
 */
export async function saveCheckpoint(repository: string, id: string, captured: Capture): Promise<string> {
  const commit = await checkpointCommit(repository, captured);
  await keepCommit(repository, id, commit);
  return commit;
}

/** The commit alone, which nothing keeps yet. */
export async function checkpointCommit(repository: string, { tree, staged }: Capture, message = 'Puffin checkpoint'): Promise<string> {
  const head = await git(repository, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']).catch(nullIfNone); // Without its commit it would look as if all of it is new.
  const parents = head ? ['-p', head] : [];
  if (staged) {
    parents.push('-p', await git(repository, ['commit-tree', staged, ...parents, '-m', 'Puffin checkpoint: what was staged']));
  }
  return git(repository, ['commit-tree', tree, ...parents], { input: message });
}

/** Keeps a commit under a name that no branch or tag shows. */
export async function keepCommit(repository: string, id: string, commit: string) {
  // The empty last word means: only when there is no such ref yet.
  await git(repository, ['update-ref', '--no-deref', `${REFS}/${id}`, commit, '']);
}

/**
 * The same for a name that is used again: in one step, so that there always is one. Deleting it first would also
 * need the lock on the packed refs of the user, which another git can hold.
 */
export async function replaceKept(repository: string, id: string, commit: string) {
  await git(repository, ['update-ref', '--no-deref', `${REFS}/${id}`, commit]);
}

/** Only when it still is the commit that we saved. A ref that points to a branch does not touch that branch. */
export async function deleteCheckpoint(repository: string, id: string, commit: string) {
  await git(repository, ['update-ref', '--no-deref', '-d', `${REFS}/${id}`, commit]);
}

export interface Entry {
  mode: string;
  oid: string;
}

export async function entriesOf(repository: string, tree: string): Promise<Map<string, Entry>> {
  const lines = (await git(repository, ['ls-tree', '-r', '-z', '--full-tree', tree])).split('\0').filter(Boolean);
  return new Map(lines.map((line) => {
    const [mode, , oid] = line.slice(0, line.indexOf('\t')).split(' ') as [string, string, string];
    return [line.slice(line.indexOf('\t') + 1), { mode, oid }];
  }));
}

export const isSameEntry = (one?: Entry, other?: Entry) => one?.oid === other?.oid && one?.mode === other?.mode;

/** Those of `paths` that cannot be in one tree with `others`: they are a folder there, or lie in one that is a file there. */
export function crossing(paths: Iterable<string>, others: Iterable<string>): Set<string> {
  const foldersOf = (path: string) => path.split('/').slice(0, -1).map((_, index, parts) => parts.slice(0, index + 1).join('/'));
  const files = new Set(others);
  const folders = new Set([...files].flatMap(foldersOf));
  return new Set([...paths].filter((path) => folders.has(path) || foldersOf(path).some((folder) => files.has(folder))));
}

/**
 * A tree where the files that became something else between `before` and `from`, and are still that, are as in `instead`.
 * Not those of `except`. Where a folder became a file, or a file a folder, and something else is there now, all of that
 * stays: putting a part back would push out the rest.
 */
export async function withEntriesOf(repository: string, tree: string, { from, before, instead, except }: { from: string; before: string; instead: string; except?: Set<string> }): Promise<string> {
  if (from === before) return tree;
  const [now, changed, old, base] = await Promise.all([tree, from, before, instead].map((one) => entriesOf(repository, one))) as [Map<string, Entry>, Map<string, Entry>, Map<string, Entry>, Map<string, Entry>];
  const paths = [...new Set([...changed.keys(), ...old.keys()])].filter((path) => !except?.has(path) && !isSameEntry(changed.get(path), old.get(path)) && isSameEntry(now.get(path), changed.get(path)) && !isSameEntry(now.get(path), base.get(path)));
  const back = new Map(paths.map((path) => [path, base.get(path)]));
  // What stays can be in the way of more.
  const stuckIn = () => {
    const coming = [...back].flatMap(([path, entry]) => (entry && !now.has(path) ? [path] : []));
    return coming.length ? crossing(coming, [...now.keys()].filter((path) => !back.has(path))) : new Set<string>();
  };
  for (let stuck = stuckIn(); stuck.size; stuck = stuckIn()) {
    for (const path of [...stuck, ...crossing(back.keys(), stuck)]) back.delete(path);
  }
  return back.size ? withEntries(repository, tree, back) : tree;
}

/** Keeps a link to this place, for in a tree. */
export const linkTo = async (repository: string, target: string): Promise<Entry> => ({ mode: '120000', oid: await git(repository, ['hash-object', '-w', '--no-filters', '--stdin'], { input: target }) });

/** A tree with these at their paths instead, or nothing there. */
export async function withEntries(repository: string, tree: string, entries: Map<string, Entry | undefined>): Promise<string> {
  const none = '0'.repeat(tree.length);
  const lines = [...entries].map(([path, entry]) => `${entry?.mode ?? '0'} ${entry?.oid ?? none}\t${path}\0`);
  return withOwnSettings(repository, { filters: false }, async (run) => {
    await run(['read-tree', '--reset', tree]);
    // First what goes, because a file can have the name of a folder.
    await run(['update-index', '-z', '--index-info'], [...lines.filter((line) => line.startsWith('0 ')), ...lines.filter((line) => !line.startsWith('0 '))].join(''));
    return run(['write-tree', '--missing-ok']);
  });
}

/** What changed between two trees, with paths as seen from the folder. */
export async function changedFiles(repository: string, folder: string, before: string, after: string): Promise<ChangedFile[]> {
  if (before === after) return [];
  const output = await git(repository, ['diff-tree', '-r', '-z', '--raw', '--numstat', '--no-renames', '--no-ext-diff', '--no-textconv', before, after]);
  const parts = output.split('\0').filter(Boolean);
  // First ":100644 100644 <old> <new> M" and the path for each file, then the lines with numbers.
  const changes = new Map<string, Pick<ChangedFile, 'change' | 'canRun'>>();
  while (parts[0]?.startsWith(':')) {
    const [about, path] = parts.splice(0, 2);
    const [was, now] = about!.slice(1).split(' ');
    const kind = about!.at(-1);
    const isOnlyRight = [was, now].sort().join() === '100644,100755';
    changes.set(path!, { change: kind === 'A' ? 'added' : kind === 'D' ? 'deleted' : 'changed', ...(isOnlyRight && { canRun: now === '100755' }) });
  }
  const binary = new Set((await Promise.all([before, after].map((tree) => binaryIn(repository, tree, [...changes.keys()])))).flat());
  return parts.map((line) => {
    const [added, removed, ...rest] = line.split('\t');
    const path = rest.join('\t');
    // Git shows "-" for the lines of a binary file.
    const isBinary = added === '-' || binary.has(path);
    return { path: relative(folder, join(repository, path)), added: isBinary ? 0 : Number(added), removed: isBinary ? 0 : Number(removed), ...changes.get(path)!, ...(isBinary && { isBinary }) };
  });
}

/** What no text has: tabs, line ends, new pages, backspaces and the colours of a terminal can be in one. */
const CONTROL = '\x01-\x07\x0e-\x1a\x1c-\x1f';
const LARGE_FILE = 'version https://git-lfs.github.com/spec/v1\n';
// eslint-disable-next-line no-control-regex -- That is what it looks for.
export const isBinaryText = (text: string) => /[\x00-\x07\x0e-\x1a\x1c-\x1f]/.test(text) || isLargeFile(text);
/** Git has only the number of a large file (LFS), and not its content. */
export const isLargeFile = (text: string) => text.startsWith(LARGE_FILE);

/** Those of the paths that are binary by the same rule. Git itself looks only for a zero, and only at the beginning. */
async function binaryIn(repository: string, tree: string, paths: string[]): Promise<string[]> {
  return filesWith(repository, tree, ['-E', '-e', `[${CONTROL}]`, '-e', `^${LARGE_FILE.trim().replaceAll('.', '\\.')}$`], paths);
}

/** At most so many paths go to one command. */
const MOST_PATHS = 500;

/** Files of a tree that have this, by the arguments for `git grep`. In all files, or only in these. */
export async function filesWith(repository: string, tree: string, what: string[], paths?: string[]): Promise<string[]> {
  const found: string[] = [];
  for (let at = 0; at === 0 || at < (paths?.length ?? 0); at += MOST_PATHS) {
    if (paths && !paths.length) break;
    const only = paths ? ['--', ...paths.slice(at, at + MOST_PATHS)] : [];
    const output = await git(repository, ['grep', '--files-with-matches', '-z', '--text', '--no-color', '--no-recurse-submodules', ...what, tree, ...only], { env: { GIT_LITERAL_PATHSPECS: '1' } }).catch((error: unknown) => {
      if (error instanceof GitError && error.exitCode === 1 && !error.output) return ''; // Nothing has it.
      throw error;
    });
    found.push(...output.split('\0').filter(Boolean).map((line) => line.slice(tree.length + 1)));
  }
  return found;
}

/**
 * The lines of one file, by its content, that have this. Git reads it, so it can be larger than what `git` gives
 * at once. The settings of the user can put the number of the line or the column before each.
 */
export const linesWith = (repository: string, oid: string, pattern: string): Promise<string> =>
  git(repository, ['grep', '-h', '--text', '--no-color', '--no-line-number', '--no-column', '-E', '-e', pattern, oid], { isWhole: true }).catch((error: unknown) => {
    if (error instanceof GitError && error.exitCode === 1 && !error.output) return ''; // Nothing has it.
    throw error;
  });

const exists = (path: string) => access(path, constants.F_OK).then(() => true, () => false);
