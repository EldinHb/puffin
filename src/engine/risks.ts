import { existsSync, globSync, lstatSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { git } from './git.ts';
import { GIT_OPTIONS_WITH_VALUE, SHELLS } from './guard.ts';
import { isInside, realPath } from './paths.ts';
import { RESERVED, RUNNERS, type Command, type Word } from './shell.ts';
import { filled, type Scope } from './values.ts';

// Finds commands that change or destroy work which a checkpoint does not hold, so that the user is asked first:
// ignored files, other branches, stashes, old commits, checkpoints themselves.
//
// It reads the command, not what a script or a piece of code inside it does, nor what comes out of an
// archive. What it cannot read, but would change or delete, counts. Adding to a file changes it too.

/** Folders that a build or an install makes again. Asking for these would teach people to say yes. */
export const MADE_AGAIN = new Set([
  'node_modules', '__pycache__', '.pytest_cache', '.mypy_cache', '.ruff_cache', '.next', '.nuxt', '.svelte-kit', '.turbo', '.cache',
  '.parcel-cache', '.vite', '.gradle', 'coverage', 'dist', 'out', 'build', 'target', '.DS_Store',
]);
const PACKERS = ['gzip', 'gunzip', 'bzip2', 'bunzip2', 'xz', 'unxz', 'compress', 'uncompress'];
/** They delete or change every file that they name. The packers put another file in its place. */
const REMOVERS = new Set(['rm', 'unlink', 'shred', 'srm', 'trash', 'truncate', 'tee', ...PACKERS]);
/** The last name is where it goes, or a folder in which the others land. */
const COPIERS = new Set(['mv', 'cp', 'install', 'ln', 'ditto', 'rsync']);
/** They change the files that they name, but only with this option. */
const IN_PLACE: Record<string, RegExp> = { sed: /^-[a-zA-Z]*i|^--in-place/, gsed: /^-[a-zA-Z]*i|^--in-place/, perl: /^-[a-zA-Z0-9]*i/, ruby: /^-[a-zA-Z0-9]*i/, gawk: /^-i$|^--include/ };
/** The option after which they name the file that they write. */
const OUTPUT: Record<string, RegExp> = { curl: /^(-[a-zA-Z#]*o|--output)$/, wget: /^(-[a-zA-Z]*O|--output-document)$/, sort: /^(-[a-zA-Z]*o|--output)$/ };
const WRITERS = new Set([...COPIERS, ...Object.keys(IN_PLACE), ...Object.keys(OUTPUT), 'dd', 'find', 'patch']);

/** They only make what is not there yet, which loses nothing. */
const MAKERS = new Set(['touch', 'mkdir']);

/** For what only wants to know the places in a command: no repository to look anything up in. */
const NOWHERE = '/dev/null';

/** One program with its words, also from inside `sh -c`, `xargs` and the like. */
export interface Call {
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
    if ('writes' in found) {
      if (!add(found.writes, folders, targets)) return UNKNOWN_FILES;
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
    for (const { files: named } of filled(source).commands) add(named, folders, targets);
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

/** Of git: what changes nothing, whatever the options. */
const GIT_READS = new Set('status log diff show rev-parse rev-list ls-files ls-tree cat-file blame grep describe shortlog merge-base for-each-ref show-ref whatchanged name-rev help version ls-remote check-ignore check-attr count-objects diff-tree diff-index diff-files cherry range-diff var'.split(' '));
/** Of git: words with which these only show something. An option that is not here can change something. */
const BRANCH_LISTS = /^(-[arvl]+|--(all|remotes|verbose|list|show-current|column|no-column|ignore-case)|--(sort|format|points-at|contains|no-contains|merged|no-merged)(=.*)?)$/;
const TAG_LISTS = /^(-l|-n\d*|--(list|column|no-column|ignore-case)|--(sort|format|points-at|contains|no-contains|merged|no-merged)(=.*)?)$/;

/** True when all of a git command can be read, and it only shows something. */
function gitOnlyShows(given: Word[], /** It gets more words when it runs. */ hasMore: boolean): boolean {
  const { command, args, texts } = readGit(given);
  if (command === undefined) return true;
  if (GIT_READS.has(command)) return true;
  if (hasMore || !args.every(({ known }) => known)) return false;
  const [action] = texts;
  // A name without one of the options that list makes a branch or a tag.
  const lists = (options: RegExp, listing: RegExp) => texts.every((text) => !text.startsWith('-') || options.test(text)) && (texts.every((text) => text.startsWith('-')) || listing.test(action!));
  switch (command) {
    case 'branch':
      return lists(BRANCH_LISTS, /^(-l|--list|--(points-at|contains|no-contains|merged|no-merged))$/);
    case 'tag':
      return lists(TAG_LISTS, /^(-l|--list|--(points-at|contains|no-contains|merged|no-merged))$/);
    case 'stash':
      return action === 'list' || action === 'show';
    case 'worktree':
      return action === 'list';
    case 'reflog':
      return action === undefined || action.startsWith('-') || action === 'show' || action === 'exists' || action === 'list';
    case 'remote':
      return action === undefined || action === 'get-url' || (texts.length === 1 && /^(-v|--verbose)$/.test(action));
    case 'config':
      return /^(--get|--get-all|--get-regexp|--list|-l|get|list)$/.test(action ?? '') && !texts.some((text) => /^--(unset|add|replace|remove|rename|edit)|^-e$/.test(text));
    case 'submodule':
      return action === 'status';
    default:
      return false;
  }
}

/**
 * Every place where this command would change or make something, as far as that can be read in it. For git, the
 * folder in which it changes something. `isUnclear` when some of it is only known when it runs.
 */
export function changedPaths(source: string, folder: string): { paths: string[]; isUnclear: boolean } {
  // The home folder counts too: `add` leaves such words out.
  const written = source.replace(/(^|[\s=>])~(?=\/)/g, `$1"${homedir()}"`);
  const targets: string[] = [];
  const folders = [folder];
  let isUnclear = false;
  for (const found of readAll(written, 0)) {
    if ('writes' in found) isUnclear = !add(found.writes, folders, targets) || isUnclear;
    else if (found.program === 'cd' || found.program === 'pushd') enter(found.args, folders);
    else if (MAKERS.has(found.program)) isUnclear = !add(plain(found.args), folders, targets) || isUnclear;
    else if (found.program !== 'git') isUnclear = ofCall(found, folders, NOWHERE, targets) !== null || isUnclear;
    else if (!gitOnlyShows(found.args, found.hasMore)) {
      const other = readGit(found.args).folder;
      targets.push(...folders.filter(Boolean).map((one) => resolve(one, other ?? '.')));
      ofGit(found.args, folders, targets);
    }
  }
  return { paths: targets.map((path) => realPath(path)), isUnclear: isUnclear || folders.includes('') };
}

/** True when this command changes something in a place, or something that git keeps for it, such as its stash. */
export function worksIn(source: string, folder: string, given: string): boolean {
  const place = realPath(given);
  const targets: string[] = [];
  const folders = [folder];
  for (const found of readAll(source, 0)) {
    if ('writes' in found) add(found.writes, folders, targets);
    else if (found.program === 'cd' || found.program === 'pushd') enter(found.args, folders);
    else if (MAKERS.has(found.program)) add(plain(found.args), folders, targets);
    else if (found.program === 'git') {
      const { folder: other, texts } = readGit(found.args);
      const here = other === null ? folders : folders.map((one) => resolve(one, other));
      const named = found.args.some(({ text }) => /^--(git-dir|work-tree)/.test(text)) && found.args.some(({ text }) => text.includes(place) || text.includes(given));
      for (const text of texts) if (/^--output=./.test(text)) targets.push(...here.map((one) => resolve(one, text.slice('--output='.length))));
      if (!gitOnlyShows(found.args, found.hasMore) && (named || here.some((one) => one !== '' && isInside(place, realPath(one))))) return true;
    } else ofCall(found, folders, NOWHERE, targets);
  }
  return targets.some((path) => isInside(place, realPath(path)));
}

/** True when this command names something in the project, or the project itself, to change or make it. Only what can be read in it. */
export function changesIn(source: string, folder: string, project: string): boolean {
  return changedBy(source, folder, MAKERS).targets.map((path) => realPath(path)).some((path) => isInside(project, path) || isInside(path, project));
}

function changedBy(source: string, folder: string, makers = new Set<string>()) {
  const targets: string[] = [];
  const folders = [folder];
  let isUnclear = false;
  for (const found of readAll(source, 0)) {
    if ('writes' in found) isUnclear = !add(found.writes, folders, targets) || isUnclear;
    else if (found.program === 'cd' || found.program === 'pushd') enter(found.args, folders);
    else if (makers.has(found.program)) add(plain(found.args), folders, targets);
    else isUnclear = ofCall(found, folders, NOWHERE, targets) !== null || (found.program === 'git' && discards(found.args, folders)) || isUnclear;
  }
  return { targets, folders, isUnclear };
}

/** Then nobody can tell from the words whether it loses anything. */
export const UNKNOWN_FILES = 'It changes or deletes files that are only known when it runs.';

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
  if (lost !== undefined) return `It changes or deletes a file that git ignores, so no checkpoint has it: ${lost}`;
  if (untracked.some((path) => path.endsWith('/')) || tracked.some((line) => line.startsWith('160000 '))) return 'It moves or deletes a git repository inside the project, with the commits in it.';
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

/** Every program that a command starts, as far as that can be read in it. */
export const callsIn = (source: string): Call[] => [...readAll(source, 0)].filter((found): found is Call => 'program' in found);

function* readAll(source: string, depth: number, scope?: Scope, given?: Word[]): Generator<Call | Pick<Command, 'writes'>> {
  if (depth > 5) return; // The guard asks for these.
  let commands: Command[];
  try {
    ({ commands, scope } = filled(source, scope, given));
  } catch {
    return;
  }
  for (const command of commands) {
    let { words } = command;
    while (words[0] && (RESERVED.has(words[0].text) || /^\w+\+?=/.test(words[0].text))) words = words.slice(1);
    yield* ofWords(words, command, depth, false, scope);
    if (command.writes.length) yield { writes: command.writes };
  }
}

function* ofWords(words: Word[], command: Command, depth: number, hasMore: boolean, scope: Scope): Generator<Call | Pick<Command, 'writes'>> {
  const [first, ...args] = words;
  if (!first?.known) return;
  const program = nameOf(first);
  if (SHELLS.test(program)) {
    const code = args.findIndex(({ text }) => /^-[a-z]*c[a-z]*$/i.test(text));
    const at = code < 0 ? -1 : args.findIndex(({ text }, index) => index > code && !/^[-+]/.test(text));
    const script = at >= 0 ? args[at] : code < 0 && command.input?.kind === 'text' ? command.input.text : undefined;
    if (script?.known) yield* readAll(script.text, depth + 1, scope, at >= 0 ? args.slice(at + 2) : undefined);
    return;
  }
  if (program === 'eval') {
    yield* readAll(args.map(({ text }) => text).join(' '), depth + 1, scope);
    return;
  }
  if (RUNNERS.has(program)) {
    // Any word can be the program that it starts.
    const more = hasMore || ['xargs', 'parallel', 'find'].includes(program);
    for (const [index, word] of args.entries()) {
      const name = nameOf(word);
      if (REMOVERS.has(name) || WRITERS.has(name) || SHELLS.test(name) || name === 'git' || name === 'eval') yield* ofWords(args.slice(index), command, depth, more, scope);
      else if (word.known && /\s/.test(word.text)) yield* readAll(word.text, depth + 1, scope);
    }
  }
  yield { program, args, hasMore };
}

/** Adds what this program deletes or overwrites to the targets, or says at once why to ask. */
function ofCall({ program, args, hasMore }: Call, folders: string[], repository: string, targets: string[]): string | null {
  if (program === 'git') return ofGit(args, folders, targets);
  // Then they leave the file, or only look at it.
  if (PACKERS.includes(program) && args.some(({ text }) => /^(-[a-zA-Z0-9]*[cklt]|--stdout|--keep|--list|--test)/.test(text))) return null;
  if (REMOVERS.has(program)) return !hasMore && add(plain(args), folders, targets) ? null : UNKNOWN_FILES;
  if (!WRITERS.has(program)) return null;
  const options = args.filter(({ text }) => text.startsWith('-')).map(({ text }) => text);
  const names = plain(args);
  switch (program) {
    case 'find':
      return options.includes('-delete') ? UNKNOWN_FILES : null;
    case 'dd':
      return add(args.filter(({ text }) => text.startsWith('of=')).map((word) => ({ ...word, text: word.text.slice(3) })), folders, targets) ? null : UNKNOWN_FILES;
    case 'patch':
      return names.length && add(names.slice(0, 1), folders, targets) ? null : UNKNOWN_FILES;
  }
  if (IN_PLACE[program]) return !options.some((one) => IN_PLACE[program]!.test(one)) || (!hasMore && add(names.filter(isPath), folders, targets)) ? null : UNKNOWN_FILES;
  if (OUTPUT[program]) return add(outputsOf(args, OUTPUT[program]), folders, targets) ? null : UNKNOWN_FILES;
  return hasMore ? UNKNOWN_FILES : ofCopier(program, options, names, folders, repository, targets);
}

/** The words after this option, also when they are part of it. */
function outputsOf(args: Word[], option: RegExp): Word[] {
  return args.flatMap((word, index) => {
    if (option.test(word.text)) return args[index + 1] ?? [];
    // As in --output=x, and in -ox.
    const [name, ...rest] = word.text.split('=');
    if (name!.startsWith('--')) return rest.length && option.test(name!) ? [{ ...word, text: rest.join('=') }] : [];
    const letters = /^-[a-zA-Z#]+/.exec(word.text)?.[0] ?? '';
    const end = [...letters].findIndex((_, at) => at > 0 && option.test(letters.slice(0, at + 1)));
    return end > 0 ? [{ ...word, text: word.text.slice(end + 1) }] : [];
  });
}

function ofCopier(program: string, options: string[], names: Word[], folders: string[], repository: string, targets: string[]): string | null {
  const has = (letters: string, ...long: string[]) => options.some((one) => new RegExp(`^-[a-zA-Z]*[${letters}]`).test(one) || long.includes(one.split('=')[0]!));
  if (program === 'rsync' ? has('n', '--dry-run') : program === 'install' && has('d', '--directory')) return null;
  // Here -t is the folder where it goes, except for rsync.
  if (program !== 'rsync' && program !== 'ditto' && has('t', '--target-directory')) return UNKNOWN_FILES;
  const sources: string[] = [];
  const areKnown = add(names.slice(0, -1), folders, sources);
  // What moves away is gone from where it was, also when it stays in the project.
  if (program === 'mv' || (program === 'rsync' && has('', '--remove-source-files'))) {
    if (!areKnown) return UNKNOWN_FILES;
    targets.push(...sources);
  }
  if (['mv', 'cp'].includes(program) && has('n', '--no-clobber')) return null;
  if (program === 'ln' && !has('fF', '--force')) return null;
  const last = names.at(-1);
  if (!last) return null;
  const goals: string[] = [];
  if (names.length < 2) {
    // A link with only a source lands in the folder of this moment.
    if (program === 'ln') return add([{ ...last, text: basename(last.text) }], folders, targets) ? null : UNKNOWN_FILES;
    return null;
  }
  if (program === 'rsync' && /^[^/]*:/.test(last.text)) return null; // To another computer.
  if (!add([last], folders, goals)) return UNKNOWN_FILES;
  for (const goal of goals) {
    if (!lstatSync(join(goal, '.'), { throwIfNoEntry: false })?.isDirectory()) targets.push(goal);
    else if (!areKnown) return isInside(repository, goal) ? UNKNOWN_FILES : null;
    else if (has('', '--delete', '--delete-before', '--delete-during', '--delete-after', '--delete-excluded', '--del')) targets.push(goal);
    else targets.push(...landing(program, names.slice(0, -1), folders).map((name) => join(goal, name)));
  }
  return null;
}

/** The names that these get in the folder where they go. With a slash or a dot at the end, that is what is in them. */
function landing(program: string, words: Word[], folders: string[]): string[] {
  return words.flatMap((word) => {
    const found: string[] = [];
    add([word], folders, found);
    const isInsideOf = program === 'ditto' || (program !== 'mv' && /(^|\/)\.?$/.test(word.text));
    return found.flatMap((path) => (isInsideOf && statSync(path, { throwIfNoEntry: false })?.isDirectory() ? readdirSync(path) : [basename(path)]));
  });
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
