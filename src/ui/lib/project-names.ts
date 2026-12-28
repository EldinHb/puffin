import { useEngine } from '../client.ts';
import { ownProjects, placed, placeOf } from './places.ts';

/** The projects of the user, for a choice: two with the same name also say where they are. */
export function useProjectNames(): { id: string; name: string }[] {
  const projects = useEngine((state) => state.projects);
  const repositories = useEngine((state) => state.repositories);
  const all = placed(ownProjects(projects), repositories);
  return all.map((project) => ({ id: project.id, name: [project.name, placeOf(project, all)].filter(Boolean).join(', ') }));
}
