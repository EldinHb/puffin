import { useCallback, useSyncExternalStore, type ComponentType } from 'react';
import type { TabType } from '../../plugin-api/index.ts';
import { chatStatus, visible, type ChatState, type ClientState } from '../../protocol/index.ts';
import { ChangesTab } from '../changes/ChangesTab.tsx';
import { BranchChangesTab } from '../changes/BranchChangesTab.tsx';
import { BRANCH_CHANGES, branchOf, partsOf } from '../changes/open.ts';
import { closeChat } from '../chat/actions.ts';
import { BranchesTab } from '../chat/BranchesTab.tsx';
import { ChatTab } from '../chat/ChatTab.tsx';
import { choices } from '../chat/drafts.ts';
import { BRANCHES } from '../chat/open-branches.ts';
import { hasResultProblem, resultOf } from '../chat/results.ts';
import { engineState, subscribe } from '../client.ts';
import type { IconName } from '../icons/icons.ts';
import { InboxTab } from '../inbox/InboxTab.tsx';
import { focusInside } from '../lib/focus.ts';
import { ADD } from '../manage/manage.ts';
import { PluginPage } from '../manage/PluginPage.tsx';
import { close, openTab, type Tab } from '../panes/workspace.ts';
import { keepFor, keptOf } from '../plugins/kept.ts';
import { PluginTab } from '../plugins/PluginTab.tsx';
import { tabTypeOf } from '../plugins/registry.ts';
import { pluginOf, settingsPages } from '../settings/pages.ts';
import { SettingsTab } from '../settings/SettingsTab.tsx';
import { showSnack } from '../shell/state.ts';
import { PREVIEW } from '../studio/names.ts';
import { PreviewTab } from '../studio/PreviewTab.tsx';
import { studioOf, titles } from '../studio/studio.ts';
import { AgentsTab } from '../team/AgentsTab.tsx';
import { LookTab } from '../team/Look.tsx';
import { lookOf, taskOf } from '../team/open.ts';
import { TaskTab } from '../team/TaskTab.tsx';

/** A type of tab. Adding one here is all it takes: panes, palette and restarts know nothing about types. Those of plugins come from plugins/registry.ts. */
export interface TabKind {
  icon: IconName;
  /** Has to be a plain value from the state, because tabs follow it. */
  title: (about: string | null, state: ClientState, tabId: string) => string;
  /** What is wrong with it, in words. Its icon then says so too. */
  problem?: (about: string | null, state: ClientState) => string | undefined;
  /** Shown as a dot, in words, such as "Not saved". */
  mark?: (about: string | null) => string | null;
  /** Tells when the title or the mark can be different, besides the state of the engine. */
  subscribe?: ((listener: () => void) => () => void) | undefined;
  /** Closes it. Without this, closing is all there is to it. */
  close?: (tab: Tab) => void;
  /** False when what it shows is gone. The tab then closes. */
  exists: (about: string | null, state: ClientState) => boolean;
  View: ComponentType<{ tab: Tab }>;
}

const problemOf = (chat: ChatState | undefined) => (chat && hasResultProblem(chat) ? chatStatus(chat).text : undefined);

const KINDS: Record<string, TabKind> = {
  chat: {
    icon: 'forum',
    title: (about, state, tabId) => {
      const title = about && state.chats.get(about)?.chat.title;
      if (!title) return choices.get()[tabId]?.studio ? 'New plugin' : 'New chat';
      return studioOf(about, state) ? `Chat: ${title}` : title; // The plugin, its page and its panel often have that name too.
    },
    subscribe: choices.subscribe,
    problem: (about, state) => problemOf(state.chats.get(about ?? '')),
    exists: (about, state) => about === null || state.chats.has(about),
    close: closeChat,
    View: ChatTab,
  },
  changes: {
    icon: 'difference',
    title: (about, state) => `Changes: ${state.chats.get(partsOf(about)[0])?.chat.title ?? ''}`,
    problem: (about, state) => problemOf(state.chats.get(partsOf(about)[0])),
    // Also gone once they are thrown away. Bringing them back does not open the tab again.
    exists: (about, state) => {
      const [chatId, itemId] = partsOf(about);
      const result = resultOf(state.chats.get(chatId), itemId);
      return state.chats.get(chatId)?.loaded === false || (result !== undefined && result.state !== 'thrown-away');
    },
    View: ChangesTab,
  },
  [BRANCH_CHANGES]: {
    icon: 'difference',
    title: (about) => `Changes: ${visible(branchOf(about).branch)}`,
    exists: (about, state) => {
      const { chatId, repositoryId, branch } = branchOf(about);
      return state.chats.get(chatId)?.chat.repositories.some((one) => one.repositoryId === repositoryId && one.branches?.some(({ name }) => name === branch)) ?? false;
    },
    View: BranchChangesTab,
  },
  [BRANCHES]: {
    icon: 'account_tree',
    title: () => 'Branches',
    exists: (about, state) => state.chats.has(about ?? ''),
    View: BranchesTab,
  },
  agents: {
    icon: 'groups',
    title: (about, state) => `Agents: ${state.chats.get(about ?? '')?.chat.title ?? ''}`,
    exists: (about, state) => state.chats.get(about ?? '')?.chat.team !== undefined,
    View: AgentsTab,
  },
  task: {
    icon: 'checklist',
    title: (about, state) => taskOf(about, state)?.task.title ?? '',
    exists: (about, state) => taskOf(about, state) !== undefined,
    View: TaskTab,
  },
  look: {
    icon: 'visibility',
    title: (about, state) => {
      const look = lookOf(about, state);
      return look ? `${look.name}: ${look.question}` : 'A look';
    },
    // Of a chat that is not here yet, nobody knows.
    exists: (about, state) => state.chats.get(about?.split('/')[0] ?? '')?.loaded === false || lookOf(about, state) !== undefined,
    View: LookTab,
  },
  [PREVIEW]: {
    icon: 'visibility',
    title: (about, state) => `Preview: ${titles.get()[about!] ?? studioOf(about, state)?.name ?? ''}`,
    subscribe: titles.subscribe,
    exists: (about, state) => studioOf(about, state) !== undefined,
    View: PreviewTab,
  },
  inbox: {
    icon: 'inbox',
    title: () => 'Inbox',
    exists: () => true,
    View: InboxTab,
  },
  settings: {
    icon: 'settings',
    title: (about, { plugins }) => {
      const page = settingsPages(plugins).find(({ id }) => id === about);
      const name = page?.tab ?? page?.name ?? 'Settings';
      return pluginOf(about ?? '') === null ? name : `Settings: ${name}`;
    },
    exists: (about, { plugins }) => settingsPages(plugins).some((page) => page.id === about),
    View: SettingsTab,
  },
  plugin: {
    icon: 'extension',
    title: (about, state) => (about === ADD ? 'Add a plugin' : `Plugin: ${state.plugins.find(({ id }) => id === about)?.manifest.name ?? ''}`),
    exists: (about, state) => about === ADD || state.plugins.some(({ id }) => id === about),
    View: PluginPage,
  },
};

/** Of a plugin that is off, or that this version does not have. */
const GONE: TabKind = { icon: 'extension', title: () => '', exists: () => false, View: () => null };

/** By plugin type, so that each kind stays the same object. */
const ofPlugins = new WeakMap<TabType, TabKind>();

export function kindOf(kind: string): TabKind {
  if (KINDS[kind]) return KINDS[kind];
  const found = tabTypeOf(kind);
  if (!found) return GONE;
  const { type, icon } = found;
  const known = ofPlugins.get(type);
  if (known) return known;
  const made: TabKind = {
    icon,
    title: (about) => type.title(about ?? ''),
    mark: (about) => type.mark?.(about ?? '') ?? null,
    subscribe: type.subscribe,
    exists: (about, state) => tabTypeOf(kind, state) !== null && about !== null && type.exists(about),
    close: (tab) => closePluginTab(tab, type),
    View: PluginTab,
  };
  ofPlugins.set(type, made);
  return made;
}

/** With what it kept. When the user could miss something, it can be undone. */
function closePluginTab({ id, kind, about }: Tab, type: TabType) {
  const kept = keptOf(kind, about!);
  const said = type.closed?.(about!, kept);
  close(id);
  keepFor(kind, about!, undefined);
  if (!said) return;
  showSnack(said, {
    name: `Bring back “${type.title(about!)}”`,
    run: () => {
      keepFor(kind, about!, kept);
      focusInside(openTab(kind, about).id);
    },
  });
}

export function closeTab(tab: Tab) {
  const { close: closeKind } = kindOf(tab.kind);
  if (closeKind) closeKind(tab);
  else close(tab.id);
}

export const titleOf = (tab: Tab) => kindOf(tab.kind).title(tab.about, engineState(), tab.id);

/** Something about a tab that has to be a plain value. */
export function useOfTab<T extends string | null | undefined>(tab: Tab, select: (kind: TabKind, state: ClientState) => T): T {
  const kind = kindOf(tab.kind);
  const follow = useCallback(
    (listener: () => void) => {
      const stops = [subscribe(listener), kind.subscribe?.(listener)];
      return () => stops.forEach((stop) => stop?.());
    },
    [kind],
  );
  return useSyncExternalStore(follow, () => select(kindOf(tab.kind), engineState()));
}

export const useTitle = (tab: Tab) => useOfTab(tab, (kind, state) => kind.title(tab.about, state, tab.id));
