import { existsSync, globSync, lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { git } from './git.ts';
import { GIT_OPTIONS_WITH_VALUE, RESERVED, RUNNERS, SHELLS } from './guard.ts';
import { isInside, realPath } from './paths.ts';
import { readScript, type Command, type Word } from './shell.ts';

// Finds commands that destroy work which a checkpoint does not hold, so that the user is asked first:
// ignored files, other branches, stashes, old commits, checkpoints themselves.
//
// It reads the command, not what a script inside it does. What it cannot read, but would delete, counts.

/** Folders that a build or an install makes again. Asking for these would teach people to say yes. */
const MADE_AGAIN = new Set([
  'node_modules', '__pycache__', '.pytest_cache', '.mypy_cache', '.ruff_cache', '.next', '.nuxt', '.svelte-kit', '.turbo', '.cache',
  '.parcel-cache', '.vite', '.gradle', 'coverage', 'dist', 'out', 'build', 'target', '.DS_Store',
]);
const REMOVERS = new Set(['rm', 'unlink', 'shred', 'truncate']);
const WRITERS = new Set(['mv', 'cp', 'install', 'ln', 'tee', 'dd', 'sed', 'gsed', 'perl', 'find']);

/** One program with its words, also from inside `sh -c`, `xargs` and the like. */
interface Call {
  program: string;
  args: Word[];
  /** It gets more words when it runs, as with xargs. */
  hasMore: boolean;
}

/**
 * Why the user has to agree with this command, or null. `folder` is where it starts. In the worktrees
 * the user agreed to work without a checkpoint; only what git ignores there still counts.
 */
export async function destroys(source: string, folder: string, repository: string, worktrees: string[] = []): Promise<string | null> {
  const targets: string[] = [];
  const folders = [folder];
  for (const found of readAll(source, 0)) {
    if ('overwrites' in found) {
      if (!add(found.overwrites, folders, targets)) return UNKNOWN_FILES;
      continue;
    }
    const reason = found.program === 'cd' || found.program === 'pushd' ? enter(found.args, folders) : ofCall(found, folders, repository, targets);
    if (reason) return reason;
  }
  return destroysFiles(repository, targets, worktrees);
}

/** True when this command changes, moves or deletes one of these files, or a folder around it. Only what can be read in it. */
export function changesOneOf(files: string[], source: string, folder: string): boolean {
  if (!files.length) return false;
  const { targets, folders } = changedBy(source, folder);
  try {
    for (const { files: named } of readScript(source).commands) add(named, folders, targets);
  } catch {
    // Not a command that can be read.
  }
  return targets.map((path) => realPath(path)).some((path) => files.some((file) => isInside(path, file)));
}

/** True when this command deletes or overwrites something that is in the project now. For when there is no checkpoint at all. */
export function changesSomething(source: string, folder: string, project: string): boolean {
  const { targets, isUnclear } = changedBy(source, folder);
  return isUnclear || targets.map(whereItIs).some((path) => path !== null && isInside(project, path));
}

function changedBy(source: string, folder: string) {
  const targets: string[] = [];
  const folders = [folder];
  let isUnclear = false;
  for (const found of readAll(source, 0)) {
    if ('overwrites' in found) isUnclear = !add(found.overwrites, folders, targets) || isUnclear;
    else if (found.program === 'cd' || found.program === 'pushd') enter(found.args, folders);
    else isUnclear = ofCall(found, folders, '/dev/null', targets) !== null || (found.program === 'git' && discards(found.args, folders)) || isUnclear;
    if (!('overwrites' in found) && found.program === 'tee') add(plain(found.args), folders, targets); // Also when it adds.
  }
  return { targets, folders, isUnclear };
}

const UNKNOWN_FILES = 'It deletes or overwrites files that are only known when it runs.';

/** Why these files or folders cannot be got back from a checkpoint once they are gone, or null. */
export async function destroysFiles(repository: string, paths: string[], worktrees: string[] = []): Promise<string | null> {
  const there = [...new Set(paths.map(whereItIs))].filter((path) => path !== null).filter((path) => isInside(repository, path));
  for (const worktree of worktrees) {
    const inside = there.filter((path) => path !== worktree && isInside(worktree, path));
    const found = await destroysFiles(worktree, inside);
    if (found) return found;
    for (const path of inside) there.splice(there.indexOf(path), 1);
  }
  if (!there.length) return null;
  for (const path of there) {
    const parts = relative(repository, path).toLowerCase().split(sep);
    if (path === repository || parts.includes('.git') || existsSync(join(path, '.git'))) return 'It deletes or changes git’s own files, with the commits in them.';
  }
  const list = (...options: string[]) => git(repository, ['--literal-pathspecs', 'ls-files', '-z', ...options, '--', ...there]).then((text) => text.split('\0').filter(Boolean));
  const ignores = ['--others', '--ignored', '--exclude-standard'];
  // Git itself fails on `--directory` for a path deep in an ignored folder. Without it the list is only longer.
  const [ignored, untracked, tracked] = await Promise.all([list(...ignores, '--directory').catch(() => list(...ignores)), list('--others'), list('--stage')]);
  const lost = ignored.find((path) => !path.split('/').some((part) => MADE_AGAIN.has(part)));
  if (lost !== undefined) return `It deletes or overwrites a file that git ignores, so no checkpoint has it: ${lost}`;
  if (untracked.some((path) => path.endsWith('/')) || tracked.some((line) => line.startsWith('160000 '))) return 'It deletes a git repository inside the project, with the commits in it.';
  return null;
}

/** The real place, when the way to it goes through a link. Null when there is nothing. */
function whereItIs(path: string): string | null {
  try {
    lstatSync(path);
    return join(realpathSync.native(dirname(path)), basename(path));
  } catch {
    return null;
  }
}

function* readAll(source: string, depth: number): Generator<Call | Pick<Command, 'overwrites'>> {
  if (depth > 5) return; // The guard asks for these.
  let commands: Command[];
  try {
    ({ commands } = readScript(source));
  } catch {
    return;
  }
  for (const command of commands) {
    let { words } = command;
    while (words[0] && (RESERVED.has(words[0].text) || /^\w+\+?=/.test(words[0].text))) words = words.slice(1);
    yield* ofWords(words, command, depth, false);
    if (command.overwrites.length) yield { overwrites: command.overwrites };
  }
}

function* ofWords(words: Word[], command: Command, depth: number, hasMore: boolean): Generator<Call | Pick<Command, 'overwrites'>> {
  const [first, ...args] = words;
  if (!first?.known) return;
  const program = nameOf(first);
  if (SHELLS.test(program)) {
    const code = args.findIndex(({ text }) => /^-[a-z]*c[a-z]*$/i.test(text));
    const script = code >= 0 ? args.slice(code + 1).find(({ text }) => !/^[-+]/.test(text)) : command.input?.kind === 'text' ? command.input.text : undefined;
    if (script?.known) yield* readAll(script.text, depth + 1);
    return;
  }
  if (program === 'eval') {
    yield* readAll(args.map(({ text }) => text).join(' '), depth + 1);
    return;
  }
  if (RUNNERS.has(program)) {
    // Any word can be the program that it starts.
    const more = hasMore || ['xargs', 'parallel', 'find'].includes(program);
    for (const [index, word] of args.entries()) {
      const name = nameOf(word);
      if (REMOVERS.has(name) || WRITERS.has(name) || SHELLS.test(name) || name === 'git' || name === 'eval') yield* ofWords(args.slice(index), command, depth, more);
      else if (word.known && /\s/.test(word.text)) yield* readAll(word.text, depth + 1);
    }
  }
  yield { program, args, hasMore };
}

/** Adds what this program deletes or overwrites to the targets, or says at once why to ask. */
function ofCall({ program, args, hasMore }: Call, folders: string[], repository: string, targets: string[]): string | null {
  if (program === 'git') return ofGit(args, folders, targets);
  if (REMOVERS.has(program)) return !hasMore && add(plain(args), folders, targets) ? null : UNKNOWN_FILES;
  if (!WRITERS.has(program)) return null;
  const options = args.filter(({ text }) => text.startsWith('-')).map(({ text }) => text);
  const names = plain(args);
  switch (program) {
    case 'find':
      return options.includes('-delete') ? UNKNOWN_FILES : null;
    case 'tee':
      return options.some((one) => one === '-a' || one === '--append') || add(names, folders, targets) ? null : UNKNOWN_FILES;
    case 'sed':
    case 'gsed':
    case 'perl':
      return !options.some((one) => /^-[a-zA-Z]*i|^--in-place/.test(one)) || (!hasMore && add(names.filter(isPath), folders, targets)) ? null : UNKNOWN_FILES;
    case 'dd':
      return add(args.filter(({ text }) => text.startsWith('of=')).map((word) => ({ ...word, text: word.text.slice(3) })), folders, targets) ? null : UNKNOWN_FILES;
    default: {
      // cp, mv, install and ln: the last one is where it goes, or a folder in which the others land.
      if (options.some((one) => /^-[a-zA-Z]*t|^--target-directory/.test(one)) || hasMore) return UNKNOWN_FILES;
      if (options.some((one) => /^-[a-zA-Z]*n|^--no-clobber/.test(one)) || (program === 'ln' && !options.some((one) => /^-[a-zA-Z]*f|^--force/.test(one)))) return null;
      const last = names.at(-1);
      if (!last || names.length < 2) return null;
      const goals: string[] = [];
      if (!add([last], folders, goals)) return UNKNOWN_FILES;
      const sources: string[] = [];
      const areKnown = add(names.slice(0, -1), folders, sources);
      for (const goal of goals) {
        const isFolder = lstatSync(goal, { throwIfNoEntry: false })?.isDirectory();
        if (isFolder && !areKnown) return isInside(repository, goal) ? UNKNOWN_FILES : null;
        targets.push(...(isFolder ? sources.map((one) => join(goal, basename(one))) : [goal]));
        // What moves out of the project is gone from it.
        if (program === 'mv' && !isInside(repository, goal)) targets.push(...sources);
      }
      return null;
    }
  }
}

function readGit(given: Word[]) {
  let index = 0;
  let folder: string | null = null;
  while (given[index]?.text.startsWith('-')) {
    if (given[index]!.text === '-C' && given[index + 1]?.known) {
      const next = given[index + 1]!.text;
      folder = folder === null || isAbsolute(next) ? next : join(folder, next);
    }
    index += GIT_OPTIONS_WITH_VALUE.has(given[index]!.text) ? 2 : 1;
  }
  const args = given.slice(index + 1);
  const texts = args.map(({ text }) => text);
  // Letters can stand together, and git also takes the first part of a long option.
  const has = (letters: string, ...long: string[]) =>
    texts.some((text) => (/^-[a-zA-Z]/.test(text) ? [...letters].some((letter) => text.slice(1).split('=')[0]!.includes(letter)) : text.length > 3 && long.some((one) => one.startsWith(text.split('=')[0]!))));
  return { command: given[index]?.text.toLowerCase(), args, texts, has, folder };
}

const WITH_TOOL = 'Commands cannot change git’s settings here. Use the tool mcp__puffin__git with the action';
const BY_USER = 'Commands cannot change git’s settings here, and this needs that. Ask the user to do it in a terminal.';

/**
 * What to do instead of a git command that would fail halfway, because it writes in git's settings.
 * The sandbox keeps those closed, since they can start programs.
 */
export function needsGitTool(source: string): string | null {
  for (const found of readAll(source, 0)) {
    if (!('program' in found) || found.program !== 'git') continue;
    const { command, texts, has } = readGit(found.args);
    const [action = ''] = texts;
    const names = texts.filter((text) => !text.startsWith('-'));
    switch (command) {
      case 'config': {
        const reads = has('l', '--list', '--get', '--get-all', '--get-regexp', '--get-urlmatch') || ['list', 'get'].includes(action) || (names.length < 2 && !has('e', '--unset', '--unset-all', '--remove-section', '--edit'));
        if (!reads || action === 'edit') return `${WITH_TOOL} “set”, for this project only.`;
        break;
      }
      case 'remote':
        if (action === 'add') return `${WITH_TOOL} “add-remote”.`;
        if (action === 'set-url') return `${WITH_TOOL} “change-remote”.`;
        if (action === 'remove' || action === 'rm') return `${WITH_TOOL} “remove-remote”.`;
        if (action === 'rename' || action === 'set-branches') return BY_USER;
        break;
      case 'branch':
        if (has('u', '--set-upstream-to', '--unset-upstream')) return `${WITH_TOOL} “follow”.`;
        if (has('mM', '--move')) return `${WITH_TOOL} “rename-branch”.`;
        if (has('cC', '--copy', '--edit-description')) return BY_USER;
        if (has('t', '--track')) return NO_TRACK;
        break;
      case 'switch':
      case 'checkout':
        if (has('t', '--track') && !texts.includes('--')) return NO_TRACK;
        break;
      case 'fetch':
      case 'pull':
        if (has('', '--set-upstream')) return `${WITH_TOOL} “follow”.`;
        break;
      case 'worktree':
        if (action === 'add') return `${WITH_TOOL} “add-worktree”.`;
        if (action === 'remove') return `${WITH_TOOL} “remove-worktree”.`;
        if (action === 'move' || action === 'repair') return BY_USER;
        break;
      case 'sparse-checkout':
        if (action !== 'list' && action !== 'check-rules') return BY_USER;
        break;
      case 'submodule':
        if (['add', 'init', 'deinit', 'sync', 'set-url', 'set-branch', 'absorbgitdirs'].includes(names[0] ?? '') || has('', '--init')) return BY_USER;
    }
  }
  return null;
}

const NO_TRACK = 'Leave out --track, which fails here halfway. Make the branch from the remote one, as in `git switch -c topic origin/topic`: Puffin then lets it follow by itself.';

/**
 * Git commands that throw away or replace work in the folder that is not committed. A checkpoint has
 * that work, so this only counts without one.
 */
function discards(given: Word[], folders: string[]): boolean {
  const { command, args, texts, has, folder } = readGit(given);
  const here = folder === null ? folders : folders.map((one) => resolve(one, folder));
  const [action] = texts;
  const names = plain(args);
  switch (command) {
    case 'reset':
      return has('', '--hard', '--merge') || args.some(({ known }) => !known);
    case 'restore':
      return !has('S', '--staged') || has('W', '--worktree');
    case 'checkout': {
      if (has('fp', '--force', '--patch', '--ours', '--theirs', '--pathspec-from-file') || texts.includes('--') || args.some(({ known }) => !known)) return true;
      if (has('bB', '--orphan')) return false;
      // One name is a branch or a file. Git takes the branch when it is both, but asking is safe.
      return names.length > 1 || names.some(({ text }) => /[*?[:]/.test(text) || here.some((one) => existsSync(resolve(one, text))));
    }
    case 'switch':
      return has('f', '--force', '--discard-changes');
    case 'stash':
      return action === undefined || action.startsWith('-') || action === 'push' || action === 'save';
    case 'read-tree':
      return has('u', '--reset');
    case 'checkout-index':
      return has('f', '--force');
    case 'apply':
      return !has('', '--check', '--stat', '--numstat', '--summary', '--cached') || has('', '--apply', '--index');
    case 'clean':
      return !has('n', '--dry-run');
    case 'merge':
    case 'rebase':
    case 'cherry-pick':
    case 'revert':
    case 'am':
      return has('', '--abort', '--skip');
    case 'merge-file':
      return !has('p', '--stdout');
    default:
      return false;
  }
}

/** Git commands after which something is gone that no checkpoint has. */
function ofGit(given: Word[], folders: string[], targets: string[]): string | null {
  const { command, args, texts, has, folder } = readGit(given);
  const here = folder === null ? folders : folders.map((one) => resolve(one, folder));
  const [action] = texts;
  const isUnclear = args.some(({ known, splits }) => !known && splits);
  if (texts.some((text) => text.includes('refs/puffin'))) return 'It names Puffin’s checkpoints.';
  const branch = 'It deletes or moves a branch, and commits that only that branch has can be lost.';
  switch (command) {
    case 'clean':
      if (has('n', '--dry-run')) return null;
      return has('xX') || isUnclear || texts.join('').replace(/[^f]/g, '').length > 1 ? 'It deletes files that git ignores or repositories inside the project, which no checkpoint has.' : null;
    case 'branch':
      return has('Df', '--force') || isUnclear ? branch : null;
    case 'checkout':
      return has('B') || isUnclear ? branch : null;
    case 'switch':
      return has('C', '--force-create') || isUnclear ? branch : null;
    case 'rebase':
      return has('', '--update-refs') ? branch : null;
    case 'fetch':
    case 'pull':
      return texts.some((text) => /^\+?[^:/]*(\/[^:]*)?:(?!\/\/)(?!refs\/remotes\/)./.test(text) && !/^[\w.-]+@/.test(text)) || has('u', '--update-head-ok') ? branch : null;
    case 'update-ref':
    case 'symbolic-ref':
      return has('d', '--delete', '--stdin') || texts.filter((text) => !text.startsWith('-')).length > 1 ? branch : null;
    case 'tag':
      return has('df', '--delete', '--force') || isUnclear ? 'It deletes or moves a tag.' : null;
    case 'stash':
      return action === 'drop' || action === 'clear' || isUnclear ? 'It deletes stashed work, which no checkpoint has.' : null;
    case 'gc':
    case 'prune':
    case 'maintenance':
      return 'It cleans up old commits, after which lost work cannot be found again.';
    case 'repack':
      return has('dA') ? 'It cleans up old commits, after which lost work cannot be found again.' : null;
    case 'reflog':
      return action === 'expire' || action === 'delete' || isUnclear ? 'It deletes git’s list of old commits, with which lost work can be found again.' : null;
    case 'worktree':
      if (action === 'remove') return 'It deletes another worktree, with what is only there.';
      return action === 'prune' || isUnclear ? 'It removes what git knows about other worktrees.' : null;
    case 'submodule':
      return action === 'update' && has('f', '--force') ? 'It deletes changes inside a submodule, which no checkpoint has.' : null;
    case 'rm':
    case 'mv':
      add(plain(args), here, targets);
      return null;
    default:
      return null;
  }
}

/** False when a word is only known when it runs. A relative word counts from every folder it could be in. */
function add(words: Word[], folders: string[], targets: string[]): boolean {
  for (const { text, known, pattern } of words) {
    if (!known && !pattern && !/^~\//.test(text)) return false;
    if ((known && !text) || text.startsWith('~')) continue; // Not in the project, or else the sandbox decides.
    if (!isAbsolute(text) && folders.includes('')) return false;
    for (const folder of folders) {
      if (known) targets.push(resolve(folder, text));
      // Two stars are one to a shell. It skips hidden files; that a pattern matches them here is no harm.
      else targets.push(...globSync(text.replace(/\*{2,}/g, '*'), { cwd: folder }).map((one) => resolve(folder, one)));
    }
  }
  return true;
}

/** Remembers a folder that the script goes to. An empty one stands for unknown. */
function enter(args: Word[], folders: string[]): null {
  const to = plain(args)[0];
  folders.push(...(to?.known && to.text !== '-' ? folders.filter(Boolean).map((from) => resolve(from, to.text)) : ['']));
  return null;
}

const plain = (words: Word[]) => {
  const end = words.findIndex(({ text }) => text === '--');
  return words.filter(({ text, known }, index) => (end >= 0 && index > end) || (!(known && text.startsWith('-')) && index !== end));
};
/** Not the code that sed and perl get as a word: that has no file by its name. */
const isPath = ({ known, pattern, text }: Word) => known || pattern || !/^s\W/.test(text);
const nameOf = ({ text }: Word) => text.split('/').at(-1)!.toLowerCase();
