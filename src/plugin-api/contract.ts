import type { z } from 'zod';
import type { Permission } from '../protocol/index.ts';

/**
 * What the engine half of a plugin offers: to its own window half, and to other plugins with the
 * permission. Everything that passes is plain JSON, because an outside plugin is another process and a
 * window can be on another computer.
 */
export interface Contract {
  calls: Record<string, Call>;
  topics: Record<string, Topic>;
}

export interface Call {
  /** What another plugin needs for it. Null: only for its own window half, after something the user did. */
  permission: Permission | null;
  params: z.ZodType;
  result: z.ZodType;
}

/**
 * Something to follow for as long as it is on the screen. Whoever starts to follow first gets a value
 * that is complete by itself, also after a lost connection; later values say in their type whether they
 * add to it or take its place. The engine keeps nothing for whoever does not listen.
 */
export interface Topic {
  permission: Permission | null;
  params: z.ZodType;
  value: z.ZodType;
}

export const contract = <const C extends Contract>(all: C): C => all;

export type CallParams<C extends Contract, K extends keyof C['calls']> = z.output<C['calls'][K]['params']>;
export type CallResult<C extends Contract, K extends keyof C['calls']> = z.output<C['calls'][K]['result']>;
export type TopicParams<C extends Contract, K extends keyof C['topics']> = z.output<C['topics'][K]['params']>;
export type TopicValue<C extends Contract, K extends keyof C['topics']> = z.output<C['topics'][K]['value']>;
