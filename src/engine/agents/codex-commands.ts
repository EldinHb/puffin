import { join, relative, resolve, sep } from 'node:path';
import { SHELLS } from '../guard.ts';
import { isInside, realPath } from '../paths.ts';
import { isNowhere, readScript, RESERVED, RUNNERS, type Command, type Word } from '../shell.ts';
import { filled } from '../values.ts';
import { leavesFolder, readsKeys, ruleInWords } from './claude-tools.ts';

// Codex does everything with commands, also reading and searching. These find the ones that only read,
// and the simple ones that change files of the project. What is not certain is neither.

/** Programs that write nothing, whatever their options. */
const READERS = new Set(
  '[ basename cat cd cksum cmp column comm cut diff dirname du echo egrep false fgrep grep head id jq ls md5 nl paste printf pwd readlink realpath shasum sleep stat tail test tr true type uname wc which whoami'.split(' '),
);
/** These only read without such an option. A long one can be cut short. */
const READS_WITHOUT: Record<string, RegExp> = {
  date: /^(-s|--s)/,
  file: /^(-[a-zA-Z]*C|--c)/,
  find: /^-(exec|execdir|ok|okdir|delete|fprint|fprint0|fprintf|fls)$/,
  rg: /^(--pre|--hostname-bin|-[a-zA-Z]*z|--search-zip)/,
  sort: /^(-[a-zA-Z]*[oT]|--o|--co|--t)/,
};
/** Of git, with options that write a file or start a program left out. */
const GIT_READERS = new Set('blame cat-file describe diff for-each-ref log ls-files ls-tree merge-base name-rev rev-list rev-parse shortlog show status'.split(' '));
const GIT_WRITES = /^(--ou|--ext|--textc|-O|--op)/;
/** With these words after them they only show something. */
const GIT_LISTS: Record<string, RegExp> = {
  branch: /^(-[arv]+|--show-current|--list|--all|--remotes|--verbose)$/,
  remote: /^(-v|--verbose)$/,
  stash: /^list$/,
  tag: /^(-l|--list)$/,
  worktree: /^list$/,
};
/** They change what they name, and nothing else. */
const EDITORS = new Set(['cp', 'mkdir', 'mv', 'rm', 'rmdir', 'touch']);

/** Nothing to run, also as Codex shows that: its model sends an empty command now and then. */
export const isNothing = (command: string) => /^[ \t\n]*$|^\/bin\/(ba|z)?sh -l?c (''|"")$/.test(command);

const NAMED_SHELL = /^((\/usr)?\/bin\/)?(ba|z)?sh$/;

/**
 * The command that Codex gives a hook. Up to now that is always a text, and it refuses a list from its
 * model itself. A list is the program with its arguments. Null when it is neither, so nobody can judge it.
 */
export function commandIn(command: unknown): string | null {
  if (typeof command === 'string') return command;
  if (!Array.isArray(command) || !command.length || !command.every((word) => typeof word === 'string')) return null;
  const [shell, option, script] = command as [string, string?, string?];
  if (command.length === 3 && NAMED_SHELL.test(shell) && /^-l?c$/.test(option!)) return script!;
  return command.map((word) => (/^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`)).join(' ');
}

export type Does = 'reads' | 'edits' | 'other';

/**
 * A command that can be ended at any moment and leaves nothing half done: it only reads or waits. Never one with git, which holds
 * a lock in the repository also for some commands that only read.
 */
export const canEndEarly = (command: string, cwd: string) => !/\bgit\b/.test(command) && whatItDoes(command, cwd, []) === 'reads';

/** What a command does at most. "edits" is only for files of these projects that no program runs by itself. */
export function whatItDoes(source: string, cwd: string, projects: string[], rules: string[] = [], /** With files that the user gave, to copy from. */ given?: string): Does {
  if (isNothing(source)) return 'reads';
  const { commands, complete } = read(source, true);
  if (!complete || !commands.length) return 'other';
  // In a loop or a function it is not certain where the next one starts.
  const places = (some: Command[]) => some.filter(({ words }) => words.some(({ text }) => text === 'cd')).length;
  if (places(commands) !== places(read(source).commands)) return 'other';
  let does: Does = 'reads';
  let at = cwd;
  for (const found of commands) {
    const command = { ...found, words: withoutSigns(found.words) };
    const [first, ...args] = command.words;
    const one = command.words.length ? ofCommand(command, at, projects, rules, given) : 'reads';
    const written = command.writes.filter((word) => !isNowhere(word));
    if (one === 'other' || !written.every((word) => isOurs(word, at, projects))) return 'other';
    if (one === 'edits' || written.length) does = 'edits';
    if (first?.text !== 'cd') continue;
    if (args.length !== 1 || !args[0]!.known || /^[-~]/.test(args[0]!.text)) return 'other';
    at = resolve(at, args[0]!.text);
  }
  return does;
}

/**
 * Without the words of loops and conditions around it. Of a value for a variable of the script itself
 * nothing is left either: where it is used, it is filled in. Another one can say which program runs.
 */
function withoutSigns(given: Word[]): Word[] {
  let words = given;
  while (words[0]?.known && RESERVED.has(words[0].text) && words[0].text !== 'function') words = words.slice(1);
  const isOwn = ({ text, list }: Word) => !list && /^(?!(path|fpath|cdpath|manpath|module_path)=)[a-z_][a-z\d_]*=/.test(text);
  if (words.length > 0 && words.every(isOwn)) return [];
  const first = words[0]?.text;
  if (first === 'for') return isOwn({ ...words[1]!, text: `${words[1]?.text}=` }) && words.slice(3).every(({ known, pattern }) => known || pattern) ? [] : words;
  return words.length === 1 && ['done', 'fi', '}'].includes(first!) ? [] : words;
}

function ofCommand({ words, files }: Command, cwd: string, projects: string[], rules: string[], given?: string): Does {
  const [first, ...args] = words as [Word, ...Word[]];
  if (rules.some((rule) => covers(rule, words))) return 'reads';
  // A variable can be a key. A pattern names files, which is fine to read.
  if (!first.known || !args.every(({ known, pattern }) => known || pattern)) return 'other';
  const texts = args.map(({ text }) => text);
  const named = [...texts.map((text) => (text.startsWith('-') ? (text.split('=')[1] ?? '') : text)), ...files.map(({ text }) => text)];
  if (named.some((path) => path && readsKeys(cwd, 'Read', { path }))) return 'other';
  const program = first.text;
  if (READERS.has(program)) return 'reads';
  const not = Object.hasOwn(READS_WITHOUT, program) ? READS_WITHOUT[program] : undefined;
  if (not) return texts.some((text) => not.test(text)) ? 'other' : 'reads';
  if (program === 'git') return readsGit(texts) ? 'reads' : 'other';
  if (program === 'sed') return ofSed(args, cwd, projects);
  if (!EDITORS.has(program)) return 'other';
  const paths = args.filter(({ text }) => !text.startsWith('-'));
  const isSource = ({ text, known }: Word, index: number) => program === 'cp' && index < paths.length - 1 && known && given !== undefined && isInside(given, realPath(resolve(cwd, text)));
  return paths.length && paths.every((word, index) => isOurs(word, cwd, projects) || isSource(word, index)) ? 'edits' : 'other';
}

function readsGit(texts: string[]): boolean {
  const [command = '', ...rest] = texts[0] === '--no-pager' ? texts.slice(1) : texts;
  if (GIT_READERS.has(command)) return !rest.some((text) => GIT_WRITES.test(text));
  const lists = Object.hasOwn(GIT_LISTS, command) ? GIT_LISTS[command] : undefined;
  return lists !== undefined && (rest.length > 0 || ['branch', 'remote', 'tag'].includes(command)) && rest.every((text) => lists.test(text));
}

/** Only printing lines, or replacing text in files of the project. A script of sed can do more, such as start a program. */
function ofSed(args: Word[], cwd: string, projects: string[]): Does {
  const texts = args.map(({ text }) => text);
  if (texts[0] === '-n' && /^\d+(,\d+)?p$/.test(texts[1] ?? '') && !texts.slice(2).some((text) => text.startsWith('-'))) return 'reads';
  if (texts[0] !== '-i') return 'other';
  const [script, ...files] = args.slice(texts[1] === '' ? 2 : 1);
  if (!script || !/^s([/|#,])(?:(?!\1)[^\\\n]|\\.)*\1(?:(?!\1)[^\\\n]|\\.)*\1[gIi0-9]*$/.test(script.text)) return 'other';
  return files.length && files.every((word) => !word.text.startsWith('-') && isOurs(word, cwd, projects)) ? 'edits' : 'other';
}

const isOurs = ({ text, known }: Word, cwd: string, projects: string[]) => known && text !== '' && projects.some((project) => closedPlace(project, /^[~/]/.test(text) ? text : join(cwd, text)) === null);

/** Why a change of this file asks: it is outside the project, or a program runs what is in it by itself. */
export function closedPlace(project: string, path: string): string | null {
  const reason = leavesFolder(project, 'Write', { file_path: path });
  if (reason) return reason;
  const parts = relative(project, resolve(project, path)).toLowerCase().split(sep);
  return ['.codex', '.agents', '.agent', '.gemini'].some((name) => parts.includes(name)) ? 'Files for agents can run commands, or tell an agent what to do.' : null;
}

function read(source: string, isFilled = false): { commands: Command[]; complete: boolean } {
  try {
    return isFilled ? filled(source) : readScript(source);
  } catch {
    return { commands: [], complete: false };
  }
}

// What the user allows for good is kept as "exactly:" or "start:" with the words of the command, or as
// "tool:" with a tool of an MCP server.

/** Of these, another option or file does not make it another kind of work. */
const TOOLS = new Set(['cargo', 'dotnet', 'go', 'gradle', './gradlew', 'make', 'mvn', 'npm', 'pnpm', 'swift', 'yarn']);
/** These start any program that is named after them. */
const STARTS_ANY = new Set(['dlx', 'exec', 'x']);
const PLAIN = /^[a-zA-Z][\w:.-]*$/;

/** What the user could allow for good with this command, or null when that is hard to say in words. */
export function ruleFor(source: string, where = 'this project'): { rule: string; words: string } | null {
  const { commands, complete } = read(source);
  const [command] = commands;
  if (!complete || commands.length !== 1 || !command || command.files.length || command.input || /[`\n*]/.test(source)) return null;
  const words = command.words.map(({ text }) => text);
  const [program = '', sub = '', name = ''] = words;
  // The words have to look like what was asked, and not hold a piece of code.
  if (!command.words.every(({ known, text }) => known && /^[\w@%+=:,./-]+$/.test(text)) || /^\w+=/.test(program)) return null;
  if (SHELLS.test(program) || RUNNERS.has(program) || program === 'rm') return null;
  const start = !TOOLS.has(program) || !PLAIN.test(sub) || STARTS_ANY.has(sub) ? null : sub !== 'run' ? [program, sub] : PLAIN.test(name) ? [program, sub, name] : null;
  const rule = `${start ? 'start' : 'exactly'}:${JSON.stringify(start ?? words)}`;
  const inWords = ruleInWords({ toolName: 'Bash', ruleContent: start ? `${start.join(' ')} *` : words.join(' ') });
  return inWords === null ? null : { rule, words: `${inWords}, in ${where}` };
}

function covers(rule: string, words: Word[]): boolean {
  const [, kind, given] = /^(exactly|start):(.*)$/s.exec(rule) ?? [];
  if (!kind || !words.every(({ known }) => known)) return false;
  const wanted = JSON.parse(given!) as string[];
  return (kind === 'start' || words.length === wanted.length) && wanted.every((word, index) => words[index]?.text === word);
}

export interface PatchedFile {
  path: string;
  kind: 'add' | 'update' | 'delete';
}

/** The files in a patch of Codex, also the places to which it moves them. Null when it is not one. */
export function filesInPatch(patch: string): PatchedFile[] | null {
  const files: PatchedFile[] = [];
  for (const line of patch.split('\n')) {
    const [, kind, path] = /^\s*\*\*\* (Add File|Update File|Delete File|Move to): (.+?)\s*$/.exec(line) ?? [];
    if (kind) files.push({ path: path!, kind: kind === 'Update File' ? 'update' : kind === 'Delete File' ? 'delete' : 'add' });
  }
  return files.length ? files : null;
}

/** Codex also takes a patch as a command. That would be hard to judge, and it has a tool for it. */
export const isPatchCommand = (source: string) => /\bapply_?patch\b/.test(source) && source.includes('*** Begin Patch');
