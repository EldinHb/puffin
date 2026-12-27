import { lstatSync } from 'node:fs';
import { KEEP_WITH_PROJECT, ProblemError, type Chat, type ChatRepository, type Params, type Project, type ProjectRepository } from '../protocol/index.ts';
import { gitPlacesOf } from './folder.ts';
import type { Chats } from './chats.ts';
import { isInside } from './paths.ts';
import type { Plugins } from './plugins.ts';
import { openRepository, repository } from './repositories.ts';
import { newId, type Store } from './store.ts';

/** One that was removed comes back with `bringBack`. */
export async function addProject(store: Store, folder: string, bringBack: (projectId: string) => void = () => {}): Promise<string> {
  const { id, name } = await openRepository(store, folder);
  const itsOwn = store.allProjects().filter(({ repositories }) => repositories[0]!.repositoryId === id);
  const open = itsOwn.find(({ removedAt }) => !removedAt);
  if (open) return open.id;
  const removed = itsOwn.at(-1);
  if (removed) {
    bringBack(removed.id);
    return removed.id;
  }
  const project: Project = { id: newId(), name, createdAt: Date.now(), repositories: [{ repositoryId: id, access: 'change' }], notes: null, studio: null };
  store.putProject(project);
  return project.id;
}

export function updateProject(store: Store, { projectId, repositories, ...given }: Params<'updateProject'>) {
  const project = known(store, projectId);
  if (repositories) checkTogether(store, repositories);
  store.putProject({ ...project, ...given, repositories: repositories ?? project.repositories });
}

/** Stops what works in it first: when Puffin is cut off there, the project is still whole. */
export function removeProject(store: Store, chats: Chats, plugins: Plugins, projectId: string) {
  const project = known(store, projectId);
  if (project.studio) throw new ProblemError('invalid', 'This is a plugin that you are making, and not a folder of yours.');
  chats.endIn(projectId);
  store.write(() => {
    const removedAt = Date.now();
    plugins.onProject(projectId, 'removed');
    chats.removeWith(projectId, removedAt);
    store.putProject({ ...project, removedAt });
  });
}

export function restoreProject(store: Store, chats: Chats, plugins: Plugins, projectId: string) {
  const project = store.allProjects().find(({ id }) => id === projectId);
  if (!project) throw new ProblemError('not-found', 'This project was removed too long ago to bring it back.', 'Open its folder again.');
  store.write(() => {
    store.putProject({ ...project, removedAt: null });
    chats.restoreWith(projectId);
    plugins.onProject(projectId, 'restored');
  });
}

/** What goes on in it, for the question before it is removed. */
export function lookAtProject(store: Store, chats: Chats, plugins: Plugins, projectId: string) {
  known(store, projectId);
  const { stops, waits } = chats.goesOnIn(projectId);
  const others = plugins.inProject(projectId);
  return { goesOn: [...stops, ...waits, ...others], stops: stops.length + others.length > 0 };
}

function known(store: Store, projectId: string): Project {
  const project = store.project(projectId);
  if (!project) throw new ProblemError('not-found', 'This project does not exist any more.');
  return project;
}

/** After the chats that are too old are deleted. */
export function purgeProjects(store: Store) {
  const before = Date.now() - KEEP_WITH_PROJECT;
  for (const project of store.allProjects()) if (project.removedAt && project.removedAt < before) store.purgeProject(project, isGone);
}

/** Only when the system says that it does not exist. What cannot be read now may be there. */
function isGone(folder: string): boolean {
  try {
    lstatSync(folder);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT';
  }
}

/** Whether these can be in one project or chat. One alone always can. */
export function checkTogether(store: Store, list: ProjectRepository[]) {
  const all = list.map(({ repositoryId }) => repository(store, repositoryId));
  if (all.length < 2) return;
  const places = new Map(all.map(({ id, folder }) => [id, gitPlacesOf(folder)]));
  for (const [index, { id, folder, name, noWorktrees }] of all.entries()) {
    if (all.findIndex((one) => one.id === id) !== index) throw new ProblemError('invalid', `${name} is there twice.`);
    // Without a copy, Accept could not be one step for all.
    if (noWorktrees) throw new ProblemError(noWorktrees.code, `${name} cannot stand beside other repositories. ${noWorktrees.code === 'no-commits' ? 'It has no commit yet.' : 'It is not in a git repository.'}`, 'Make it a git repository with a first commit, or work in it alone.');
    const place = places.get(id);
    const same = all.find((one) => one.id !== id && place && places.get(one.id)?.common === place.common);
    // Both would change the same branch.
    if (same) throw new ProblemError('invalid', `${name} and ${same.name} belong to the same git repository, so they cannot stand beside each other.`, 'Choose one folder of it. The folder at its top has everything.');
    const inner = all.find((one) => one.id !== id && isInside(place?.top ?? folder, one.folder));
    if (inner) throw new ProblemError('invalid', `${inner.name} is inside ${name}, so they cannot stand beside each other.`, 'Choose only the outer one.');
  }
}

/** The new list of a chat. What is there stays, with its copy. */
export function changedList(store: Store, { repositories: before, worksInFolder }: Chat, list: ProjectRepository[]): ChatRepository[] {
  const missing = before.find(({ repositoryId }) => !list.some((one) => one.repositoryId === repositoryId));
  if (missing) throw new ProblemError('invalid', `${repository(store, missing.repositoryId).name} cannot leave this chat.`, 'Start a new chat without it.');
  if (list.length > 1 && worksInFolder) {
    throw new ProblemError('invalid', 'This chat works in the folder itself, so no other repository can stand beside it.', 'Start a new chat.');
  }
  const known = (id: string) => before.find(({ repositoryId }) => repositoryId === id);
  const theirs = list.find(({ repositoryId, access }) => access === 'change' && known(repositoryId)?.ofOthers);
  if (theirs) throw new ProblemError('invalid', `This chat looks at the work of someone else in ${repository(store, theirs.repositoryId).name}, so it can only read there.`, 'Start a new chat to change something.');
  checkTogether(store, list);
  return list.map((one) => ({ worktree: null, ...known(one.repositoryId), ...one }));
}
