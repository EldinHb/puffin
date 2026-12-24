import { realpathSync, statSync } from 'node:fs';
import { basename, isAbsolute } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { ProblemError, toProblem, type Brought, type Project } from '../protocol/index.ts';
import { repositoryOf } from './git.ts';
import { whatFolderBrings } from './folder.ts';
import { newId, type Store } from './store.ts';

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
  };
  const added = store.projectIn(path); // Someone may have opened it at the same moment.
  if (added) return added.id;
  store.putProject(project);
  void findRepository(store, project);
  return project.id;
}

/** Only for what the user saw: when the folder brings something else by now, they look again. */
export async function trustProject(store: Store, projectId: string, seen: Brought[]) {
  const folder = store.project(projectId)?.folder;
  const brings = folder === undefined ? [] : await whatFolderBrings(folder);
  const project = store.project(projectId);
  if (!project) throw new ProblemError('not-found', 'This project does not exist any more.');
  if (!isDeepStrictEqual(brings, seen)) {
    store.putProject({ ...project, brings });
    throw new ProblemError('folder-changed', 'The folder changed while you were looking.', 'Look at what it brings now, and decide again.');
  }
  store.putProject({ ...project, brings, trustedAt: Date.now() });
}

/** What the folders bring may have changed while the engine was not running. */
export async function refreshUntrusted(store: Store) {
  for (const project of store.projects()) {
    if (project.trustedAt !== null) continue;
    const brings = await whatFolderBrings(project.folder);
    if (!isDeepStrictEqual(brings, project.brings)) store.putProject({ ...project, brings });
  }
}

/** The repository of a project, or null. Lets the window know when that changed. */
export async function findRepository(store: Store, project: Project): Promise<string | null> {
  try {
    const repository = await repositoryOf(project.folder);
    noteCheckpoints(store, project.id, null);
    return repository;
  } catch (error) {
    noteCheckpoints(store, project.id, toProblem(error));
    return null;
  }
}

export function noteCheckpoints(store: Store, projectId: string, noCheckpoints: Project['noCheckpoints']) {
  const project = store.isOpen ? store.project(projectId) : undefined;
  if (project && project.noCheckpoints?.message !== noCheckpoints?.message) store.putProject({ ...project, noCheckpoints });
}

function existingFolder(folder: string): string {
  try {
    const path = realpathSync.native(folder);
    if (isAbsolute(folder) && statSync(path).isDirectory()) return path;
  } catch {
    // Explained below.
  }
  throw new ProblemError('folder-missing', `There is no folder at ${folder}.`, 'Choose another folder.');
}
