import { realpathSync, statSync } from 'node:fs';
import { basename, isAbsolute } from 'node:path';
import { ProblemError } from '../protocol/index.ts';
import { newId, type Store } from './store.ts';

export function addProject(store: Store, folder: string): string {
  const path = existingFolder(folder);
  const known = store.projectIn(path);
  if (known) return known.id;
  const project = { id: newId(), name: basename(path) || path, folder: path, createdAt: Date.now(), noCheckpoints: null };
  store.putProject(project);
  return project.id;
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
