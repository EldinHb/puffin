import type { Project } from '../../protocol/index.ts';
import { createStore } from '../lib/store.ts';
import { openTab } from '../panes/workspace.ts';

/** What “Auto with Puffin’s safeguards” asks about, beside what you were doing. */
export const openSafeguards = () => openTab('settings', 'safeguards', { isBeside: true });

/** The part of the page about projects to go to as soon as it is drawn: the id of a project or a repository. */
export const wantedPart = createStore<string | null>(null);

/** Shows the settings of a project or a repository beside what you were doing. */
export function openRepositorySettings(id: string) {
  openTab('settings', 'projects', { isBeside: true });
  wantedPart.set(id);
}

/** A project of one repository is that repository on the page. */
export const openProjectSettings = ({ id, repositories }: Project) => openRepositorySettings(repositories.length > 1 ? id : repositories[0]!.repositoryId);
