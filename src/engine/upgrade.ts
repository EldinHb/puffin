// Before protocol version 8 a project was one folder. These turn what was stored then into a project
// with one repository, which has the same id. What is newer already comes back as it is.

type Json = Record<string, unknown>;

/** The repository that was in a project. Null when the project is not from then. */
export function repositoryIn(project: Json): Json | null {
  return 'folder' in project ? project : null; // The schema leaves out what a repository does not have.
}

export function upgradeProject(project: Json): Json {
  if (!('folder' in project)) return project;
  const { id, name, createdAt } = project;
  return { id, name, createdAt, repositories: [{ repositoryId: id, access: 'change' }], notes: null, studio: null };
}

export function upgradeChat(chat: Json): Json {
  return 'repositories' in chat ? chat : { ...chat, repositories: [{ repositoryId: chat.projectId, access: 'change', worktree: null }], worksInFolder: true };
}

export function upgradeTurn(turn: Json, projectId: unknown): Json {
  const gaps = (Array.isArray(turn.checkpointGaps) ? turn.checkpointGaps : []) as unknown[];
  return { ...turn, checkpointGaps: gaps.map((gap) => (typeof gap === 'string' ? { repositoryId: projectId, what: gap } : gap)) };
}

export function upgradeItem(item: Json, projectId: unknown): Json {
  if (item.kind !== 'result' || 'repositories' in item) return item;
  const { files, ...rest } = item;
  return { ...rest, repositories: [{ repositoryId: projectId, files, tests: null, gaps: [], accepted: null }], state: 'shown', problem: null, canBringBack: false };
}
