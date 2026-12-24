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
  /** A hook, because what can be done depends on what is in view. `cannot` is the reason that it is shown and cannot be chosen. */
  useCommands?: () => Record<string, { run: () => void; cannot?: string | null }>;
  Settings?: ComponentType;
}

export interface TabType {
  title: (about: string) => string;
  /** False when what it is about is gone, so that a saved layout does not bring it back. */
  exists: (about: string) => boolean;
  View: ComponentType<TabProps>;
}

export interface TabProps {
  /** What it shows, as one text that is saved with the layout. Opening the same again goes to the tab that is there. */
  about: string;
  /** A tab that is not in view stays as it is. It can rest: stop drawing, and keep its text and place. */
  isInView: boolean;
  /** What it kept, such as a draft and how far it was scrolled. Also after a restart. */
  kept: unknown;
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
