import type { ComponentType } from 'react';
import type { Problem } from '../protocol/index.ts';
import type { CallParams, CallResult, Contract, TopicParams, TopicValue } from './contract.ts';

/**
 * The part of a built-in plugin in the window. It draws with the components and tokens of Puffin. Panels
 * of outside plugins do not get this: they draw in a sandboxed frame, with `PluginLink` over a message port.
 */
export interface WindowPlugin {
  id: string;
  /** By the ids in the manifest. */
  sidebars: Record<string, ComponentType>;
  /** A hook, for the number on the icon of a category. Null shows none. */
  useCount?: Record<string, () => number | null>;
  tabs: Record<string, TabType>;
  /** Asked each time that the commands are shown or a key is pressed, because what can be done depends on what is in view. `cannot` is the reason that it cannot be chosen. */
  commands?: () => Record<string, { run: () => void; cannot?: string | null }>;
  /** What the palette adds for these words, best first. Commands of the manifest are there already. */
  find?: (text: string) => Promise<Found[]>;
  Settings?: ComponentType;
  /** Above the projects in the list of chats, for what goes on out of view. It draws nothing when there is nothing. */
  InChats?: ComponentType;
  /** What the user has to know while they look elsewhere, besides what chats tell. */
  news?: { /** All that holds now. Null while that is not known. */ now: () => PluginNews[] | null; subscribe: (listener: () => void) => () => void };
}

/** One notification of the system. It can appear on a locked screen, so no code, commands or paths. */
export interface PluginNews {
  /** The tab that a click opens, by its id in the manifest and what it is about. */
  tabId: string;
  about: string;
  /** The same one is told once. */
  key: string;
  at: number;
  title: string;
  /** What is the matter, in a few words. */
  text: string;
}

export interface Found {
  id: string;
  title: string;
  sub?: string;
  /** As in a manifest. */
  icon: string;
  /** What it is, in a word, such as "File". */
  kind: string;
  /** It is exactly what was typed, such as the issue of a link. It comes first. */
  isExact?: boolean;
  run: () => void;
}

export interface TabType {
  title: (about: string) => string;
  /** False when what it is about is gone, so that a saved layout does not bring it back. */
  exists: (about: string) => boolean;
  /** Shown as a dot at the tab, in words, such as "Not saved". */
  mark?: (about: string) => string | null;
  /** Tells when one of the three above can be different. Not needed for what is in the state of Puffin itself. */
  subscribe?: (listener: () => void) => () => void;
  /** What the `+` of a pane offers, for a tab with `isInPlus`. The pane has the focus when one is run. */
  choices?: () => { text: string; sub?: string; run: () => void }[];
  /** The user closes it, with what it kept. Returns how to say so when something could be missed; then it can be undone. */
  closed?: (about: string, kept: unknown) => string | null;
  View: ComponentType<TabProps>;
}

export interface TabProps {
  /** What it shows, as one text that is saved with the layout. Opening the same again goes to the tab that is there. */
  about: string;
  /** A tab that is not in view stays as it is. It can rest: stop drawing, and keep its text and place. */
  isInView: boolean;
  /** What it kept, such as a draft and how far it was scrolled. Also after a restart. */
  kept: unknown;
  /** Undefined forgets it. */
  keep: (value: unknown) => void;
}

/** How it talks to its half in the engine. */
export interface PluginLink<C extends Contract> {
  /** Throws a ProblemError that can be shown as it is. */
  call<K extends keyof C['calls'] & string>(name: K, params: CallParams<C, K>): Promise<CallResult<C, K>>;
  /** Returns what ends it. After a lost connection it starts again by itself, and the next value is complete. */
  watch<K extends keyof C['topics'] & string>(topic: K, params: TopicParams<C, K>, on: { value: (value: TopicValue<C, K>) => void; state?: (state: WatchState) => void }): () => void;
}

/** "offline": the last value can be old. "refused" ends it, with what to do about it. */
export type WatchState = { is: 'on' | 'offline' } | { is: 'refused'; problem: Problem };
