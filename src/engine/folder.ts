import { lstatSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import type { Brought } from '../protocol/index.ts';
import { git, repositoryOf } from './git.ts';

// Looks at what a folder brings along, before the user trusts it. Nothing in the folder is run for
// this, and no settings are read: only that files exist, and the names of git's settings.

const CLAUDE_SETTINGS = ['.claude/settings.json', '.claude/settings.local.json'];
/** More than this is not worth naming one by one. */
const MOST_NAMED = 50;

const RUNS_PROGRAM = /^(core\.(sshcommand|gitproxy|editor|pager|askpass|alternaterefscommand)|sequence\.editor|credential\.(.*\.)?helper|diff\.(external|.*\.(command|textconv))|merge\..*\.driver|gpg\.(.*\.)?program|remote\..*\.(uploadpack|receivepack|vcs)|hook\..*\.command|alias\..*|pager\..*|(diff|merge)tool\..*\.cmd|submodule\..*\.update|include\.path|includeif\..*\.path)$/i;

/** The folders whose Claude settings count: the project, and those above it in the same repository. */
export async function settingsFolders(folder: string): Promise<string[]> {
  const top = await repositoryOf(folder).catch(() => folder);
  const folders = [folder];
  while (folders[0] !== top && dirname(folders[0]!) !== folders[0]) folders.unshift(dirname(folders[0]!));
  return folders[0] === top ? folders : [folder];
}

export async function whatFolderBrings(folder: string): Promise<Brought[]> {
  const settings = (await settingsFolders(folder)).flatMap((from) =>
    CLAUDE_SETTINGS.flatMap((name) => found('claude-settings', join(from, name), relative(folder, join(from, name)))),
  );
  return [...settings, ...(await gitHooks(folder)), ...(await gitSettings(folder))].slice(0, MOST_NAMED);
}

async function gitHooks(folder: string): Promise<Brought[]> {
  try {
    const hooks = resolve(folder, await git(folder, ['rev-parse', '--git-path', 'hooks']));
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
    const { ino, size, mtimeMs, mode } = lstatSync(path);
    return [{ kind, name, version: [ino, size, mtimeMs, mode].join('-') }];
  } catch {
    return [];
  }
}

function isProgram(path: string) {
  const stat = statSync(path, { throwIfNoEntry: false });
  return stat !== undefined && stat.isFile() && (stat.mode & 0o111) !== 0;
}
