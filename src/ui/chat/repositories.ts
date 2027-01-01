import type { Access, Project, ProjectRepository } from '../../protocol/index.ts';
import { engineState, request } from '../client.ts';
import { drawNow, panelElement } from '../lib/focus.ts';
import { placeOf } from '../lib/places.ts';
import { tabById, type Tab } from '../panes/workspace.ts';
import { openRepositorySettings } from '../settings/open.ts';
import { openMenu, showSnack, type MenuItem } from '../shell/state.ts';
import { attempt, openChat } from './actions.ts';
import { choices, choose, lastChoice, resolve } from './drafts.ts';
import { chooseFolder } from '../shell/folders.ts';

// The repositories of a new chat, a running one, or a project. With one, nothing shows but a way to add another.

/** What has a list of repositories, and how to change it. */
export interface Place {
  list: ProjectRepository[];
  project: Project | null;
  /** By draft key: where it is said when something goes wrong. */
  key: string;
  isRunning: boolean;
  /** Why no other can come beside it. */
  cannotAdd: string | null;
  set: (list: ProjectRepository[]) => Promise<unknown>;
}

export const nameOf = (repositoryId: string) => engineState().repositories.find(({ id }) => id === repositoryId)?.name ?? '';

/** Why this one has to be alone. */
export const whyAlone = (repositoryId: string | undefined) => engineState().repositories.find(({ id }) => id === repositoryId)?.noWorktrees?.message ?? null;

/** The repositories of the chat in a tab, which may not have started. */
export function placeOfTab(tab: Tab): Place | null {
  if (tab.kind !== 'chat') return null;
  const state = engineState();
  if (tab.about !== null) {
    const chat = state.chats.get(tab.about)?.chat;
    if (!chat) return null;
    return {
      list: chat.repositories.map(({ repositoryId, access }) => ({ repositoryId, access })),
      project: state.projects.find(({ id }) => id === chat.projectId) ?? null,
      key: chat.id,
      isRunning: true,
      cannotAdd: chat.worksInFolder ? (whyAlone(chat.repositories[0]!.repositoryId) ?? 'This chat works in the folder itself. A new chat can have more.') : null,
      set: (repositories) => request('updateChat', { chatId: chat.id, repositories }),
    };
  }
  const { project, repositories } = resolve(state, choices.get()[tab.id] ?? lastChoice.get());
  if (!project) return null;
  return {
    list: repositories,
    project,
    key: tab.id,
    isRunning: false,
    cannotAdd: whyAlone(repositories[0]?.repositoryId),
    set: (repositories) => Promise.resolve(choose(tab.id, { projectId: project.id, repositories: isSame(repositories, project.repositories) ? null : repositories })),
  };
}

const isSame = (one: ProjectRepository[], other: ProjectRepository[]) =>
  one.length === other.length && one.every(({ repositoryId, access }, index) => other[index]!.repositoryId === repositoryId && other[index]!.access === access);

export const withAccess = (list: ProjectRepository[], repositoryId: string, access: Access) => list.map((one) => (one.repositoryId === repositoryId ? { ...one, access } : one));

/** Offers the folders that are known, and any other. */
export function pickRepository(anchor: HTMLElement, have: ProjectRepository[], pick: (repositoryId: string) => Promise<unknown>) {
  const all = engineState().repositories;
  const others = all.filter(({ id }) => !have.some(({ repositoryId }) => repositoryId === id));
  const chooseOther = async () => {
    const folder = await chooseFolder();
    if (folder) await pick((await request('openRepository', { folder })).repositoryId);
  };
  if (!others.length) return void chooseOther();
  openMenu(anchor, 'Add a repository', [
    ...others.map((one): MenuItem => ({ text: one.name, sub: placeOf(one, all) ?? one.folder, icon: 'folder', cannot: one.noWorktrees?.message ?? null, run: () => void pick(one.id) })),
    { text: 'Choose another folder', icon: 'folder_open', run: () => void chooseOther() },
  ]);
}

export function addRepository(anchor: HTMLElement, place: Place) {
  pickRepository(anchor, place.list, (repositoryId) =>
    attempt(place.key, async () => {
      if (place.list.some((one) => one.repositoryId === repositoryId)) return;
      await place.set([...place.list, { repositoryId, access: 'change' }]);
      if (place.isRunning) showSnack(`${nameOf(repositoryId)} is in this chat, from the next message on.`);
    }),
  );
}

/** By name, from the palette or the sidebar: at the chip that has the same. */
export function addRepositoryIn(tab: Tab) {
  const shown = tab.about === null ? tab : openChat(tab.about);
  drawNow();
  const place = placeOfTab(tabById(shown.id)!);
  const anchor = panelElement(shown.id)?.querySelector<HTMLElement>('.composer .repositories, .composer .folder, .composer .model');
  if (place && anchor) addRepository(anchor, place);
}

/** One item, for a chat that has a single repository. */
export const addItem = (anchor: HTMLElement, place: Place): MenuItem => ({
  text: 'Add a repository',
  sub: 'For work that goes over more than one',
  icon: 'add',
  cannot: place.cannotAdd,
  run: () => addRepository(anchor, place),
});

/** For a chat with several. */
export function openRepositories(anchor: HTMLElement, place: Place) {
  const { list, project, isRunning } = place;
  const all = engineState().repositories;
  const change = (next: ProjectRepository[]) => void attempt(place.key, () => place.set(next));
  const openOne = ({ repositoryId, access }: ProjectRepository) => {
    const result = engineState().chats.get(place.key)?.items.findLast((item) => item.kind === 'result');
    const hasWork = result?.kind === 'result' && result.state === 'open' && result.repositories.some((one) => one.repositoryId === repositoryId && one.files.length > 0);
    const choice = (to: Access, text: string, sub: string): MenuItem => ({ text, sub, checked: access === to, run: () => change(withAccess(list, repositoryId, to)) });
    openMenu(anchor, nameOf(repositoryId), [
      { head: nameOf(repositoryId) },
      choice('change', 'Change', 'The agent may change files in it'),
      choice('read', 'Only read', hasWork ? 'What it changed there leaves the result with the next message' : 'Nothing in it changes'),
      // A chat that runs has a copy of it already.
      ...(isRunning ? [] : [{ text: 'Leave it out', icon: 'close', run: () => change(list.filter((one) => one.repositoryId !== repositoryId)) } satisfies MenuItem]),
    ]);
  };
  openMenu(anchor, 'Repositories', [
    { head: isRunning ? 'Repositories, from the next message on' : 'Repositories' },
    ...list.map((one): MenuItem => {
      const repository = all.find(({ id }) => id === one.repositoryId);
      const where = repository && placeOf(repository, all);
      return { text: nameOf(one.repositoryId), sub: [one.access === 'change' ? 'Change' : 'Only read', where].filter(Boolean).join(' · '), icon: 'folder', run: () => openOne(one) };
    }),
    { text: 'Add a repository', icon: 'add', run: () => addRepository(anchor, place) },
    ...(project && !isSame(list, project.repositories)
      ? [{ text: `Use these for every new chat in ${project.name}`, icon: 'check', run: () => void attempt(place.key, () => request('updateProject', { projectId: project.id, repositories: list })) } satisfies MenuItem]
      : []),
    ...(project && project.repositories.length > 1 ? [{ text: 'Say how they fit together', icon: 'edit', run: () => openRepositorySettings(project.id) } satisfies MenuItem] : []),
  ]);
}
