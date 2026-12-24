import { realpathSync } from 'node:fs';
import { basename, isAbsolute, normalize } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { ProblemError, toProblem, type Brought, type Params, type Project } from '../protocol/index.ts';
import type { Always } from './agents/agent.ts';
import { GitError, hasCommits, repositoryOf } from './git.ts';
import { checkFolder, readSettings, whatFolderBrings, type ProjectSettings } from './folder.ts';
import { logFault } from './log.ts';
import { newId, type Store } from './store.ts';
import { explained } from '../system/problems.ts';

export async function addProject(store: Store, folder: string): Promise<string> {
  const path = existingFolder(folder);
  const known = store.projectIn(path);
  if (known) return known.id;
  const project: Project = {
    id: newId(),
    name: basename(path) || path,
    folder: path,
    createdAt: Date.now(),
    trustedAt: null,
    brings: await whatFolderBrings(path),
    noCheckpoints: null,
    noWorktrees: null,
    addresses: [],
    allowed: [],
    sandbox: false,
    setup: null,
    test: null,
    copies: [],
  };
  const added = store.projectIn(path); // Someone may have opened it at the same moment.
  if (added) return added.id;
  store.putProject(project);
  findRepository(store, project).catch((error: unknown) => {
    if (!(error instanceof GitError)) logFault('looking for a repository', error);
  });
  return project.id;
}

/** Only for what the user saw: when the folder brings something else by now, they look again. */
export async function trustProject(store: Store, projectId: string, seen: Brought[]) {
  const folder = store.project(projectId)?.folder;
  if (folder === undefined) throw new ProblemError('not-found', 'This project does not exist any more.');
  checkFolder(folder, 'trust it');
  // First the content and then the look at the files: a change in between shows up in the look.
  const settings = readSettings(folder);
  const brings = await whatFolderBrings(folder);
  const project = store.project(projectId)!;
  if (!isDeepStrictEqual(brings, seen)) {
    store.putProject({ ...project, brings });
    throw new ProblemError('folder-changed', 'The folder changed while you were looking.', 'Look at what it brings now, and decide again.');
  }
  store.write(() => {
    store.setTrust(projectId, settings.digest);
    store.putProject({ ...project, brings, trustedAt: Date.now() });
  });
}

/** The project's Claude settings, as the user trusted them. When they changed, the user is asked again. */
export function trustedSettings(store: Store, project: Project): ProjectSettings {
  if (project.trustedAt !== null) {
    const settings = readSettings(project.folder);
    if (settings.digest === store.trust(project.id)) return settings;
    store.putProject({ ...project, trustedAt: null });
    void refreshUntrusted(store).catch((error: unknown) => logFault('looking at a folder', error));
    throw new ProblemError('not-trusted', `The Claude settings or MCP servers of ${project.name} changed, or Puffin uses more of them now.`, 'Look at what the folder brings, and trust it again.');
  }
  throw new ProblemError('not-trusted', `You have not said yet whether you trust ${project.name}.`, 'Look at what the folder brings, and trust it first.');
}

/** The same without asking anything: none when they are not trusted, or not any more. */
export function settingsIfTrusted(store: Store, project: Project): string[] {
  if (project.trustedAt === null) return [];
  try {
    const { texts, digest } = readSettings(project.folder);
    return digest === store.trust(project.id) ? texts : [];
  } catch {
    return []; // Its folder is gone, or it cannot be read. Nothing starts there either.
  }
}

export function updateProject(store: Store, { projectId, copies, ...given }: Params<'updateProject'>) {
  const project = store.project(projectId);
  if (!project) throw new ProblemError('not-found', 'This project does not exist any more.');
  const paths = copies?.map((path) => normalize(path));
  for (const path of paths ?? []) {
    if (isAbsolute(path) || path === '.' || /^(\.\.|\.git)(\/|$)/i.test(path)) throw new ProblemError('invalid', `“${path}” is not a file inside the project.`, 'Give the path from the project folder, such as .env.');
  }
  store.putProject({ ...project, ...given, copies: paths ? [...new Set(paths)] : project.copies });
}

export function allowAddress(store: Store, projectId: string, address: string) {
  const project = store.project(projectId);
  if (!project || project.addresses.some((one) => one.address === address)) return;
  store.putProject({ ...project, addresses: [...project.addresses, { address, allowedAt: Date.now() }] });
}

export function allowAlways(store: Store, projectId: string, agentId: string, { rule, rules }: Pick<Always, 'rule' | 'rules'>) {
  const project = store.project(projectId);
  if (!project || project.allowed.some((one) => one.agentId === agentId && isDeepStrictEqual(one.rules, rules))) return;
  store.putProject({ ...project, allowed: [...project.allowed, { id: newId(), agentId, rule, rules, allowedAt: Date.now() }] });
}

export function forgetAllowed(store: Store, projectId: string, id: string) {
  const project = store.project(projectId);
  if (!project) throw new ProblemError('not-found', 'This project does not exist any more.');
  store.putProject({ ...project, allowed: project.allowed.filter((one) => one.id !== id) });
}

export function forgetAddress(store: Store, projectId: string, address: string) {
  const project = store.project(projectId);
  if (!project) throw new ProblemError('not-found', 'This project does not exist any more.');
  store.putProject({ ...project, addresses: project.addresses.filter((one) => one.address !== address) });
}

/** What the folders bring may have changed while the engine was not running. */
export async function refreshUntrusted(store: Store) {
  for (const project of store.projects()) {
    if (project.trustedAt !== null) continue;
    let brings: Brought[];
    try {
      checkFolder(project.folder);
      brings = await whatFolderBrings(project.folder);
    } catch (error) {
      if (!(error instanceof ProblemError)) logFault('looking at a folder', error);
      continue; // One folder that cannot be read does not keep the engine from starting.
    }
    const now = store.isOpen ? store.project(project.id) : undefined;
    if (now?.trustedAt === null && !isDeepStrictEqual(brings, now.brings)) store.putProject({ ...now, brings });
  }
}

/** The repository of a project, or null when there is none. Lets the window know when that changed. */
export async function findRepository(store: Store, project: Project): Promise<string | null> {
  try {
    const repository = await repositoryOf(project.folder);
    note(store, project.id, null, (await hasCommits(repository)) ? null : NO_COMMITS);
    return repository;
  } catch (error) {
    const problem = toProblem(explained(error));
    if (problem.code !== 'no-git') throw error;
    note(store, project.id, problem, problem);
    return null;
  }
}

const NO_COMMITS = {
  code: 'no-commits' as const,
  message: 'This repository has no commit yet, so there is nothing to copy. Agents work in the folder itself.',
  fix: 'Make a first commit. New chats then get a copy of their own.',
};

function note(store: Store, projectId: string, noCheckpoints: Project['noCheckpoints'], noWorktrees: Project['noWorktrees']) {
  const project = store.isOpen ? store.project(projectId) : undefined;
  if (project && (project.noCheckpoints?.message !== noCheckpoints?.message || project.noWorktrees?.message !== noWorktrees?.message)) {
    store.putProject({ ...project, noCheckpoints, noWorktrees });
  }
}

function existingFolder(folder: string): string {
  if (!isAbsolute(folder)) throw new ProblemError('folder-missing', `There is no folder at ${folder}.`, 'Choose another folder.');
  let path = folder;
  try {
    path = realpathSync.native(folder);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'ENOENT' || code === 'ENOTDIR') throw new ProblemError('folder-missing', `There is no folder at ${folder}.`, 'Choose another folder.');
    if (code !== 'EACCES' && code !== 'EPERM') throw error;
  }
  checkFolder(path);
  return path;
}
