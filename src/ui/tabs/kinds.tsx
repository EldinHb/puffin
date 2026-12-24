import type { ComponentType } from 'react';
import type { ClientState } from '../../protocol/index.ts';
import { ChatTab } from '../chat/ChatTab.tsx';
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
  /** False when what it shows is gone. The tab then closes. */
  exists: (about: string | null, state: ClientState) => boolean;
  View: ComponentType<{ tab: Tab }>;
}

export const KINDS: Record<string, TabKind> = {
  chat: {
    icon: 'forum',
    title: (about, state) => (about && state.chats.get(about)?.chat.title) || 'New chat',
    exists: (about, state) => about === null || state.chats.has(about),
    View: ChatTab,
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
