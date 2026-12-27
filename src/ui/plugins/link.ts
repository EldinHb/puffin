import { useSyncExternalStore } from 'react';
import type { CallResult, Contract, PluginLink, TopicParams, TopicValue, WatchState } from '../../plugin-api/index.ts';
import { STUDIO, toProblem, type Problem } from '../../protocol/index.ts';
import { engineState, onPluginMessage, request, subscribe } from '../client.ts';

// The window's side of a plugin that runs in the engine.

interface Watch {
  /** Of the moment. Another connection needs another id. */
  id: string | null;
  isReachable: () => boolean;
  begin: () => void;
  lose: () => void;
  value: (value: unknown) => void;
  ended: (problem: Problem) => void;
}

const watches = new Set<Watch>();
const withId = (id: string) => [...watches].find((one) => one.id === id);

onPluginMessage((message) => {
  const watch = withId(message.watchId);
  if (message.type === 'plugin') watch?.value(message.value);
  else watch?.ended(message.problem);
});

// The first value after a lost connection is complete, so following again is all it takes.
subscribe(() => {
  for (const watch of [...watches]) {
    if (watch.isReachable()) {
      if (watch.id === null) watch.begin();
    } else if (watch.id !== null) watch.lose();
  }
});

/** The copy of a chat is being made at this moment, for example. */
const AGAIN_AFTER = 1500;

/** With the type of its contract: `linkTo<typeof files>('files')`. */
export function linkTo<C extends Contract>(pluginId: string): PluginLink<C> {
  return {
    async call(name, params) {
      const { value } = await request('callPlugin', { pluginId, name, params });
      return value as CallResult<C, typeof name>; // The engine checked it.
    },
    watch(topic, params, on) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let last: WatchState['is'] | undefined;
      const tell = (state: WatchState) => {
        if (state.is === last) return;
        last = state.is;
        on.state?.(state);
      };
      const end = () => {
        clearTimeout(timer);
        watches.delete(watch);
        const { id } = watch;
        watch.id = null;
        return id;
      };
      const watch: Watch = {
        id: null,
        // The studio is of Puffin itself, so it is never off.
        isReachable: () => engineState().connection === 'online' && (pluginId === STUDIO || engineState().plugins.some((one) => one.id === pluginId && one.isOn)),
        begin() {
          clearTimeout(timer);
          const id = (watch.id = crypto.randomUUID());
          request('watchPlugin', { watchId: id, pluginId, topic, params }).then(
            () => watch.id === id && tell({ is: 'on' }),
            (error: unknown) => watch.id === id && watch.ended(toProblem(error)),
          );
        },
        lose() {
          watch.id = null;
          tell({ is: 'offline' });
        },
        value(value) {
          tell({ is: 'on' });
          on.value(value as TopicValue<C, typeof topic>);
        },
        ended(problem) {
          if (problem.code === 'offline' || problem.code === 'plugin-off') return watch.lose();
          if (problem.code === 'busy') {
            timer = setTimeout(watch.begin, AGAIN_AFTER);
            return;
          }
          end();
          tell({ is: 'refused', problem });
        },
      };
      watches.add(watch);
      if (watch.isReachable()) watch.begin();
      return () => {
        const id = end();
        if (id) request('unwatchPlugin', { watchId: id }).catch(() => {}); // It ended with the connection.
      };
    },
  };
}

export interface Seen<V> {
  /** Null until the first one came. Old while `state` is "offline". */
  value: V | null;
  state: WatchState | null;
}

const NOTHING: Seen<never> = { value: null, state: null };
const nobody = () => () => {};
/** Between leaving something and looking at it again, such as when a list is drawn anew. */
const LINGER = 1000;

/**
 * A topic of which each value is complete, for all who look at the same. The last value stays, so that a
 * list is there at once when the user comes back to it.
 */
export function sharedTopic<C extends Contract, K extends keyof C['topics'] & string>(link: PluginLink<C>, topic: K) {
  interface One {
    seen: Seen<TopicValue<C, K>>;
    listeners: Set<() => void>;
    subscribe: (listener: () => void) => () => void;
  }
  const all = new Map<string, One>();
  const of = (params: TopicParams<C, K>): One => {
    const key = JSON.stringify(params);
    const known = all.get(key);
    if (known) return known;
    let stop: (() => void) | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const set = (change: Partial<One['seen']>) => {
      one.seen = { ...one.seen, ...change };
      for (const listener of [...one.listeners]) listener();
    };
    const one: One = {
      seen: NOTHING,
      listeners: new Set(),
      subscribe(listener) {
        clearTimeout(timer);
        one.listeners.add(listener);
        if (one.seen.state?.is === 'refused') {
          stop?.();
          stop = null; // Perhaps it can be shown now.
        }
        stop ??= link.watch(topic, params, { value: (value) => set({ value }), state: (state) => set({ state }) });
        return () => {
          one.listeners.delete(listener);
          if (one.listeners.size) return;
          timer = setTimeout(() => {
            stop?.();
            stop = null;
          }, LINGER);
        };
      },
    };
    all.set(key, one);
    return one;
  };
  return {
    /** Follows it for as long as the component is there. Without `follows` it shows what was seen last. */
    use: (params: TopicParams<C, K>, follows = true): Seen<TopicValue<C, K>> => {
      const one = of(params);
      return useSyncExternalStore(follows ? one.subscribe : nobody, () => one.seen);
    },
    /** What was seen last, without following. */
    seen: (params: TopicParams<C, K>) => of(params).seen,
    subscribe: (params: TopicParams<C, K>, listener: () => void) => of(params).subscribe(listener),
  };
}
