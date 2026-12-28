import { existsSync, lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { branchesOf, gitFolderOf, worktreesIn } from '../git-tool.ts';
import { hasOwnFilters, settingsFilesOf, settingsOf } from '../git.ts';
import { isInside } from '../paths.ts';
import type { TurnInput } from './agent.ts';

/** Where git keeps its things around the folder of a turn, and what no command may write there. */
export interface GitPlaces {
  /** The folder with the commits and settings. */
  gitFolder: string | null;
  /** Other worktrees inside the project. */
  worktrees: string[];
  branches: Awaited<ReturnType<typeof branchesOf>> | null;
  /** Files that say where git's things are or start programs. No command may write them. */
  closed: string[];
  /** The repository itself names a program that git starts for files. An agent can look at the status of git outside the sandbox. */
  hasFilters: boolean;
}

interface Where extends Pick<TurnInput, 'innerProjects'> {
  folder: string;
  repository: string | null;
}

export async function gitPlaces({ repository, folder, innerProjects }: Where): Promise<GitPlaces> {
  const inside = innerProjects.map((one) => one.folder);
  const closed = inside.map((inner) => join(inner, '.claude'));
  for (const inner of [folder, ...inside]) {
    // Without a folder of git here, one could be made, or a file that points to one elsewhere.
    if (!lstatSync(join(inner, '.git'), { throwIfNoEntry: false })?.isDirectory()) closed.push(join(inner, '.git'));
    else if (inner !== folder) closed.push(...closedInGit(join(inner, '.git')));
  }
  if (!repository) return { gitFolder: null, worktrees: [], branches: null, closed, hasFilters: false };
  const [gitFolder, worktrees, branches, files, settings] = await Promise.all([
    gitFolderOf(repository), worktreesIn(repository, folder), branchesOf(repository), settingsFilesOf(repository), settingsOf(repository),
  ]);
  return { gitFolder, worktrees, branches, closed: [...closed, ...closedInGit(gitFolder), ...files], hasFilters: hasOwnFilters(settings) };
}

/** The same for all repositories of a turn. */
export interface TurnPlaces extends Pick<GitPlaces, 'worktrees' | 'closed'> {
  /** The folders with commits and settings, of the repositories that the agent may change. */
  gitFolders: string[];
  /** Those of the others. */
  gitToRead: string[];
  /** By the top of each repository. */
  branches: Map<string, NonNullable<GitPlaces['branches']>>;
}

/** All that belongs to a repository. A project can be a part of it. */
export const topOf = ({ folder, repository }: Pick<Where, 'folder' | 'repository'>) => repository ?? folder;

/** What is only to read is closed as a whole. */
export async function placesOf({ repositories, innerProjects }: Pick<TurnInput, 'repositories' | 'innerProjects'>): Promise<TurnPlaces> {
  const all = await Promise.all(repositories.map(async (one) => ({ ...one, ...(await gitPlaces({ ...one, innerProjects: innerProjects.filter(({ folder }) => isInside(one.folder, folder)) })) })));
  return {
    worktrees: all.flatMap(({ worktrees }) => worktrees),
    closed: all.flatMap(({ closed, access, repository, folder }) => [...closed, ...(access === 'read' ? [topOf({ repository, folder })] : [])]),
    gitFolders: all.flatMap(({ gitFolder, access }) => (gitFolder && access === 'change' ? [gitFolder] : [])),
    gitToRead: all.flatMap(({ gitFolder, access }) => (gitFolder && access === 'read' ? [gitFolder] : [])),
    branches: new Map(all.flatMap(({ repository, branches }) => (repository && branches ? [[repository, branches]] : []))),
  };
}

/** The rest of git's folder is for commands, or they could not commit. */
export function closedInGit(gitFolder: string): string[] {
  const inside = (name: string) => (existsSync(join(gitFolder, name)) ? readdirSync(join(gitFolder, name), { withFileTypes: true }).filter((one) => one.isDirectory()).map((one) => join(name, one.name)) : []);
  // A submodule can have a name with slashes, and submodules of its own.
  const modules = (name: string, depth = 0): string[] => (depth > 8 ? [] : inside(name).flatMap((one) => (existsSync(join(gitFolder, one, 'HEAD')) ? [one, ...modules(join(one, 'modules'), depth + 1)] : modules(one, depth + 1))));
  const folders = ['', ...inside('worktrees'), ...modules('modules')];
  return folders.flatMap((folder) => ['hooks', 'config', 'config.worktree', 'commondir', 'gitdir'].map((name) => join(gitFolder, folder, name)));
}

/** Commands cannot write which branch follows which, and git stops halfway when it tries. The engine does it after them. */
export function withoutFollowing(env: Record<string, string>): Record<string, string> {
  const count = Number(env.GIT_CONFIG_COUNT) || 0;
  return { ...env, [`GIT_CONFIG_KEY_${count}`]: 'branch.autoSetupMerge', [`GIT_CONFIG_VALUE_${count}`]: 'false', GIT_CONFIG_COUNT: String(count + 1) };
}
