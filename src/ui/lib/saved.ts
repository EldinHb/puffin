import { createStore, type Store } from './store.ts';

const SAVE_AFTER = 250;
const unsaved = new Map<string, () => void>();

/**
 * A store that comes back after a restart. `read` checks what was saved, because it can come from an
 * older version; it returns null for something it cannot use.
 */
export function savedStore<T>(name: string, initial: T, read: (saved: unknown) => T | null): Store<T> {
  const store = createStore(load(name, read) ?? initial);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const save = () => {
    clearTimeout(timer);
    unsaved.delete(name);
    localStorage.setItem(name, JSON.stringify(store.get()));
  };
  store.subscribe(() => {
    clearTimeout(timer);
    timer = setTimeout(save, SAVE_AFTER);
    unsaved.set(name, save);
  });
  return store;
}

function load<T>(name: string, read: (saved: unknown) => T | null): T | null {
  try {
    const text = localStorage.getItem(name);
    return text === null ? null : read(JSON.parse(text));
  } catch {
    return null;
  }
}

addEventListener('pagehide', () => {
  for (const save of [...unsaved.values()]) save();
});

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const isTextList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((one) => typeof one === 'string');
