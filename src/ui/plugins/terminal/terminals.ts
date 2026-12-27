import type { terminal as contract } from '../../../plugins/terminal/contract.ts';
import { toProblem, type Place } from '../../../protocol/index.ts';
import { engineState } from '../../client.ts';
import { focusInside } from '../../lib/focus.ts';
import { activeTab, openTab } from '../../panes/workspace.ts';
import { showSnack } from '../../shell/state.ts';
import { keepFor, keptOf } from '../kept.ts';
import { linkTo, sharedTopic } from '../link.ts';
import { copiesOf, isPlaceThere, placeName, readPlace, whereNow, placeKey } from '../where.ts';

export const link = linkTo<typeof contract>('terminal');
export const all = sharedTopic(link, 'all');
export const TERMINAL = 'terminal.terminal';

/** Undefined when it is gone, and null when that is not known yet. */
export const terminalOf = (id: string) => {
  const { value } = all.seen({});
  return value ? value.terminals.find((one) => one.id === id) : null;
};

/** Where the shell started, which is kept with the tab for a new one there. */
export const placeKept = (about: string): Place | null => {
  const kept = keptOf(TERMINAL, about);
  return typeof kept === 'string' ? (readPlace(kept)?.place ?? null) : null;
};

const SIZE = { columns: 80, rows: 24 }; // Until its tab knows better.

export async function newTerminal(place: Place, isBeside = false) {
  try {
    const { id } = await link.call('open', { place, ...SIZE });
    keepFor(TERMINAL, id, placeKey(place));
    focusInside(openTab(TERMINAL, id, { isBeside }).id);
  } catch (error) {
    const { message, fix } = toProblem(error);
    showSnack([message, fix].filter(Boolean).join(' '));
  }
}

/** Where a new one can start: next to what is in view, and otherwise in the project of the lists. */
export function placesNearby(): Place[] {
  const { kind, about } = activeTab();
  const state = engineState();
  const chat = kind === 'chat' ? state.chats.get(about ?? '')?.chat : undefined;
  const inTab = kind === TERMINAL ? placeKept(about!) : about && kind.includes('.') ? (readPlace(about)?.place ?? null) : null;
  const copyOf = chat ?? (inTab?.kind === 'copy' ? state.chats.get(inTab.chatId)?.chat : undefined);
  const project = copyOf
    ? state.projects.find(({ id }) => id === copyOf.projectId)
    : ((inTab && state.projects.find(({ repositories }) => repositories.some(({ repositoryId }) => repositoryId === inTab.repositoryId))) ?? whereNow().project);
  const own = (project?.repositories ?? []).map(({ repositoryId }): Place => ({ kind: 'own', repositoryId }));
  return [...own, ...copiesOf(copyOf)].filter((place) => isPlaceThere(place, state));
}

export const NO_PLACE = 'Open a folder first.';

/** In the folder of the user, without asking. The `+` of a pane offers the others. */
export function newTerminalNearby() {
  const { kind, about } = activeTab();
  const here = kind === TERMINAL ? placeKept(about!) : null;
  const place = here && isPlaceThere(here) ? here : placesNearby()[0];
  if (place) void newTerminal(place);
  else showSnack(NO_PLACE);
}

/** Beside what is in view, in the folder of this project, or else of any. */
export function openTerminalFor(projectId: string | null) {
  const { projects } = engineState();
  const repositoryId = (projects.find(({ id }) => id === projectId) ?? projects[0])?.repositories[0]?.repositoryId;
  if (repositoryId) void newTerminal({ kind: 'own', repositoryId }, true);
  else showSnack(NO_PLACE);
}

export function placeText(place: Place) {
  const { repositories, projects } = engineState();
  const isOneOfMore = projects.some((project) => project.repositories.length > 1 && project.repositories.some(({ repositoryId }) => repositoryId === place.repositoryId));
  const name = isOneOfMore && repositories.find(({ id }) => id === place.repositoryId)?.name;
  return [placeName(place), name].filter(Boolean).join(', ');
}

export async function end(id: string) {
  try {
    await link.call('close', { terminalId: id });
  } catch (error) {
    if (toProblem(error).code !== 'not-found') throw error;
  }
}
