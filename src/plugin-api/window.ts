import type { ComponentType } from 'react';
import type { CallParams, CallResult, Contract, TopicParams, TopicValue } from './contract.ts';

/**
 * The part of a built-in plugin in the window. Panels of outside plugins do not get this: they draw in a
 * sandboxed frame, with `PluginLink` over a message port.
 */
export interface WindowPlugin {
  id: string;
  /** By the ids in the manifest. */
  sidebars: Record<string, ComponentType>;
  tabs: Record<string, { /** From `about`, which is all that a tab remembers. */ title: (about: string | null) => string; View: ComponentType<{ about: string | null }> }>;
  commands: Record<string, () => void>;
}

/** How it talks to its half in the engine. */
export interface PluginLink<C extends Contract> {
  /** Throws a ProblemError that can be shown as it is. */
  call<K extends keyof C['calls'] & string>(name: K, params: CallParams<C, K>): Promise<CallResult<C, K>>;
  /** Starts again by itself after a lost connection. Returns what ends it. */
  watch<K extends keyof C['topics'] & string>(topic: K, params: TopicParams<C, K>, onValue: (value: TopicValue<C, K>) => void): () => void;
}
