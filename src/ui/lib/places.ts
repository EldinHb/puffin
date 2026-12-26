import type { Project, Repository } from '../../protocol/index.ts';

interface Placed {
  id: string;
  name: string;
  folder: string;
}

/** For a folder that shares its name with another one: the part of the path above it that tells them apart. */
export function placeOf(project: Pick<Placed, 'id' | 'name'>, all: Placed[]): string | null {
  const above = ({ folder }: Placed) => folder.split(/[\\/]/).filter(Boolean).slice(0, -1);
  const twins = all.filter(({ id, name }) => id !== project.id && name === project.name).map(above);
  if (!twins.length) return null;
  const own = all.filter(({ id }) => id === project.id).flatMap(above);
  for (let count = 1; count < own.length; count++) {
    const end = own.slice(-count).join('/');
    if (twins.every((twin) => twin.slice(-count).join('/') !== end)) return end;
  }
  return own.join('/');
}

/** Those of the user. A plugin that is being made is a project too, and it is found in Plugins. */
export const ownProjects = (projects: Project[]) => projects.filter(({ studio }) => !studio);

/** Each project with the folder where its agents start. */
export const placed = (projects: Project[], repositories: Repository[]): Placed[] =>
  projects.map(({ id, name, repositories: [first] }) => ({ id, name, folder: repositories.find((one) => one.id === first!.repositoryId)?.folder ?? '' }));
