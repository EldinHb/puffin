import { createHash } from 'node:crypto';
import { accessSync, closeSync, constants, fstatSync, lstatSync, opendirSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { ProblemError, type Brought } from '../protocol/index.ts';
import { notFromProject } from './agents/claude-settings.ts';
import { git, repositoryOf } from './git.ts';

// Looks at what a folder brings along, before the user trusts it. Nothing in the folder is run for
// this. Of settings it only takes names, never a value.

const CLAUDE_SETTINGS = ['.claude/settings.json', '.claude/settings.local.json'];
/** More than this is not worth naming one by one. */
const MOST_NAMED = 50;
const MAX_SETTINGS = 256 * 1024;

const RUNS_PROGRAM = /^(core\.(sshcommand|gitproxy|editor|pager|askpass|alternaterefscommand)|sequence\.editor|credential\.(.*\.)?helper|diff\.(external|.*\.(command|textconv))|merge\..*\.driver|gpg\.(.*\.)?program|remote\..*\.(uploadpack|receivepack|vcs)|hook\..*\.command|alias\..*|pager\..*|(diff|merge)tool\..*\.cmd|submodule\..*\.update|include\.path|includeif\..*\.path)$/i;

/** Throws a problem that says what is wrong when Puffin cannot read this folder. */
export function checkFolder(folder: string, after = 'choose the folder again') {
  const fix = (first: string) => `${first}, then ${after}.`;
  try {
    if (!statSync(folder).isDirectory()) throw new ProblemError('folder-missing', `This is not a folder: ${folder}.`, fix('Put the folder back'));
    opendirSync(folder).closeSync(); // macOS can allow the first look and not this one.
    accessSync(folder, constants.X_OK);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      throw new ProblemError('folder-missing', `The folder of this project is not there: ${folder}.`, fix('Put it back'));
    }
    if (code === 'EACCES' || code === 'EPERM') {
      throw new ProblemError(
        'no-access',
        `Puffin may not read the folder ${folder}. It needs the permission to read and open it.`,
        fix(`Give yourself that permission, with Get Info in Finder or \`chmod u+rx\` in a terminal. If macOS holds it back, allow Puffin in System Settings, Privacy & Security, Files & Folders`),
      );
    }
    throw error;
  }
}

/** The folders whose Claude settings count: the project, and those above it in the same repository. */
export function settingsFolders(folder: string): string[] {
  const folders = [folder];
  while (!lstatSync(join(folders[0]!, '.git'), { throwIfNoEntry: false })) {
    const above = dirname(folders[0]!);
    if (above === folders[0]) return [folder]; // Not in a repository.
    folders.unshift(above);
  }
  return folders;
}

export async function whatFolderBrings(folder: string): Promise<Brought[]> {
  const settings = settingsFolders(folder).flatMap((from) =>
    CLAUDE_SETTINGS.flatMap((name) => found('claude-settings', join(from, name), relative(folder, join(from, name)))),
  );
  return [...settings, ...(await gitHooks(folder)), ...(await gitSettings(folder)), ...ignoredSettings(folder)].slice(0, MOST_NAMED);
}

/** Such as another address for the agent. The user has to know that they are there and do nothing. */
function ignoredSettings(folder: string): Brought[] {
  try {
    const names = readSettings(folder).texts.flatMap(notFromProject);
    return [...new Set(names)].map((name) => ({ kind: 'ignored-setting', name, version: '' }));
  } catch {
    return []; // Settings that Puffin cannot read are refused when the user trusts the folder.
  }
}

/** Our own git calls have no hooks folder, so the real one has to be asked for by where it is set. */
async function hooksFolder(folder: string, ...from: ('--local' | '--global')[]): Promise<string> {
  for (const scope of from) {
    const own = await git(folder, ['config', scope, '--includes', '--type=path', '--get', 'core.hooksPath']).catch(() => null);
    if (own !== null) return resolve(await repositoryOf(folder), own);
  }
  return resolve(folder, await git(folder, ['rev-parse', '--git-common-dir']), 'hooks');
}

/** True when git would run a hook here that does more than what Puffin does itself. */
export async function runsOwnHook(repository: string, name: string): Promise<boolean> {
  const inSettings = await git(repository, ['config', '--includes', '--get-regexp', '^hook\\..*\\.event$', `^${name}$`]).catch(() => '');
  if (inSettings) return true;
  const hook = join(await hooksFolder(repository, '--local', '--global'), name);
  if (!isProgram(hook)) return false;
  const lines = readFileSync(hook, 'utf8').split('\n').filter((line) => line.trim() && !line.startsWith('#'));
  return !lines.every((line) => /^(command -v git-lfs |git lfs )/.test(line)); // Only uploads large files, as Puffin does.
}

async function gitHooks(folder: string): Promise<Brought[]> {
  try {
    const hooks = await hooksFolder(folder, '--local');
    const names = readdirSync(hooks).filter((name) => !name.endsWith('.sample')).sort();
    return names.flatMap((name) => (isProgram(join(hooks, name)) ? found('git-hook', join(hooks, name), name) : []));
  } catch {
    return []; // No git, or no hooks.
  }
}

/** Only the names of the settings: a value can be a secret. */
async function gitSettings(folder: string): Promise<Brought[]> {
  let names: string[];
  let version: string;
  try {
    // Pairs of where a setting comes from and its name. The user's own settings are not the folder's.
    const parts = (await git(folder, ['config', '--includes', '--show-scope', '--name-only', '-z', '--list'])).split('\0');
    // Another value has to count as a change too, without showing it: the file tells.
    version = found('git-program', resolve(folder, await git(folder, ['rev-parse', '--git-path', 'config'])), '')[0]?.version ?? '';
    names = parts.filter((_, index) => index % 2 === 1 && ['local', 'worktree'].includes(parts[index - 1]!));
  } catch {
    return [];
  }
  return [...new Set(names)].sort().flatMap((name): Brought[] => {
    if (/^filter\..*\.(clean|smudge|process)$/i.test(name)) return [{ kind: 'git-filter', name, version }];
    if (/^core\.fsmonitor$/i.test(name)) return [{ kind: 'git-fsmonitor', name, version }];
    return RUNS_PROGRAM.test(name) ? [{ kind: 'git-program', name, version }] : [];
  });
}

function found(kind: Brought['kind'], path: string, name: string): Brought[] {
  try {
    const { ino, size, ctimeMs, mode } = lstatSync(path);
    return [{ kind, name, version: [ino, size, ctimeMs, mode].join('-') }];
  } catch {
    return [];
  }
}

function isProgram(path: string) {
  const stat = statSync(path, { throwIfNoEntry: false });
  return stat !== undefined && stat.isFile() && (stat.mode & 0o111) !== 0;
}

export interface ProjectSettings {
  /** In the order in which they count: a later one wins. */
  texts: string[];
  /** Tells whether they are still what the user trusted. */
  digest: string;
}

/** Reads the Claude settings of a folder. What is read here is exactly what the agent gets. */
export function readSettings(folder: string): ProjectSettings {
  const files = settingsFolders(folder).flatMap((from) =>
    CLAUDE_SETTINGS.flatMap((name) => {
      const text = readPlainFile(from, name);
      return text === null ? [] : [{ path: join(from, name), text }];
    }),
  );
  return { texts: files.map(({ text }) => text), digest: createHash('sha256').update(JSON.stringify(files)).digest('hex') };
}

/** Refuses links, because they could show a file from outside the project, and anything that is not a small file. */
function readPlainFile(from: string, name: string): string | null {
  const path = join(from, name);
  const refuse = (what: string) =>
    new ProblemError('invalid', `${path} is ${what}, so Puffin does not read it.`, 'Replace it with an ordinary file, or remove it.');
  if (lstatSync(dirname(path), { throwIfNoEntry: false })?.isSymbolicLink()) throw refuse('in a folder that is a link');
  let file: number;
  try {
    file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw refuse(code === 'ELOOP' ? 'a link' : 'not readable');
  }
  try {
    const stat = fstatSync(file);
    if (!stat.isFile()) throw refuse('not an ordinary file');
    if (stat.size > MAX_SETTINGS) throw refuse('too large');
    const bytes = Buffer.alloc(MAX_SETTINGS + 1);
    let length = 0;
    for (let read = 1; read > 0 && length <= MAX_SETTINGS; length += read) read = readSync(file, bytes, length, bytes.length - length, null);
    if (length > MAX_SETTINGS) throw refuse('too large');
    return bytes.toString('utf8', 0, length);
  } finally {
    closeSync(file);
  }
}
