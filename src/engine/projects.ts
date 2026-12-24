import { realpathSync, statSync } from 'node:fs';
import { basename, isAbsolute } from 'node:path';
import { ProblemError, toProblem, type Project } from '../protocol/index.ts';
import { repositoryOf } from './git.ts';
import { newId, type Store } from './store.ts';

export function addProject(store: Store, folder: string): string {
  const path = existingFolder(folder);
  const known = store.projectIn(path);
  if (known) return known.id;
  const project = { id: newId(), name: basename(path) || path, folder: path, createdAt: Date.now(), noCheckpoints: null };
  store.putProject(project);
  void findRepository(store, project);
  return project.id;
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
