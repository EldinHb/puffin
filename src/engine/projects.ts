import { ProblemError, type Chat, type ChatRepository, type Params, type Project, type ProjectRepository } from '../protocol/index.ts';
import { gitPlacesOf } from './folder.ts';
import { isInside } from './paths.ts';
import { openRepository, repository } from './repositories.ts';
import { newId, type Store } from './store.ts';

export async function addProject(store: Store, folder: string): Promise<string> {
  const { id, name } = await openRepository(store, folder);
  const known = store.projects().find(({ repositories }) => repositories[0]!.repositoryId === id);
  if (known) return known.id;
  const project: Project = { id: newId(), name, createdAt: Date.now(), repositories: [{ repositoryId: id, access: 'change' }], notes: null, studio: null };
  store.putProject(project);
  return project.id;
}

export function updateProject(store: Store, { projectId, repositories, ...given }: Params<'updateProject'>) {
  const project = store.project(projectId);
  if (!project) throw new ProblemError('not-found', 'This project does not exist any more.');
  if (repositories) checkTogether(store, repositories);
  store.putProject({ ...project, ...given, repositories: repositories ?? project.repositories });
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
