import type { ComponentType } from 'react';
import { chatStatus, type ChatState, type ClientState } from '../../protocol/index.ts';
import { ChangesTab } from '../changes/ChangesTab.tsx';
import { partsOf } from '../changes/open.ts';
import { ChatTab } from '../chat/ChatTab.tsx';
import { hasResultProblem, resultOf } from '../chat/results.ts';
import { engineState, useEngine } from '../client.ts';
import type { IconName } from '../icons/icons.ts';
import type { Tab } from '../panes/workspace.ts';
import { SETTINGS } from '../settings/pages.ts';
import { SettingsTab } from '../settings/SettingsTab.tsx';

/** A type of tab. Adding one here is all it takes: panes, palette and restarts know nothing about types. */
export interface TabKind {
  icon: IconName;
  /** Has to be a plain value from the state, because tabs follow it. */
  title: (about: string | null, state: ClientState) => string;
  /** What is wrong with it, in words. Its icon then says so too. */
  problem?: (about: string | null, state: ClientState) => string | undefined;
  /** False when what it shows is gone. The tab then closes. */
  exists: (about: string | null, state: ClientState) => boolean;
  View: ComponentType<{ tab: Tab }>;
}

const problemOf = (chat: ChatState | undefined) => (chat && hasResultProblem(chat) ? chatStatus(chat).text : undefined);

export const KINDS: Record<string, TabKind> = {
  chat: {
    icon: 'forum',
    title: (about, state) => (about && state.chats.get(about)?.chat.title) || 'New chat',
    problem: (about, state) => problemOf(state.chats.get(about ?? '')),
    exists: (about, state) => about === null || state.chats.has(about),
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
  settings: {
    icon: 'settings',
    title: (about) => SETTINGS.find((page) => page.id === about)?.name ?? 'Settings',
    exists: (about) => SETTINGS.some((page) => page.id === about),
    View: SettingsTab,
  },
};

export const titleOf = (tab: Tab) => KINDS[tab.kind]!.title(tab.about, engineState());
export const useTitle = (tab: Tab) => useEngine((state) => KINDS[tab.kind]!.title(tab.about, state));
