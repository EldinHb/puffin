import { createStore, type Store } from './store.ts';

const SAVE_AFTER = 250;
const unsaved = new Map<string, () => void>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();

/** Saves this a moment after the last call, or when the page goes. `onDone` hears whether there was room. Without it, what was saved before stays. */
export function saveSoon(name: string, value: () => unknown, { most = Infinity, onDone }: { /** In characters. */ most?: number; onDone?: (fits: boolean) => void } = {}) {
  clearTimeout(timers.get(name));
  const save = () => {
    clearTimeout(timers.get(name));
    unsaved.delete(name);
    const fits = write(name, JSON.stringify(value()), most);
    onDone?.(fits);
  };
  timers.set(name, setTimeout(save, SAVE_AFTER));
  unsaved.set(name, save);
}

function write(name: string, text: string, most: number): boolean {
  if (text.length > most) return false;
  try {
    localStorage.setItem(name, text);
    return true;
  } catch {
    return false; // Full.
  }
}

export function forgetSaved(name: string) {
  clearTimeout(timers.get(name));
  unsaved.delete(name);
  localStorage.removeItem(name);
}

/** What was saved under this name, or undefined. */
export function loadSaved(name: string): unknown {
  try {
    const text = localStorage.getItem(name);
    return text === null ? undefined : JSON.parse(text);
  } catch {
    return undefined;
  }
}

function load<T>(name: string, read: (saved: unknown) => T | null): T | null {
  try {
    const saved = loadSaved(name);
    return saved === undefined ? null : read(saved);
  } catch {
    return null;
  }
}

/**
 * A store that comes back after a restart. `read` checks what was saved, because it can come from an
 * older version; it returns null for something it cannot use. `toSave` leaves out what is too large to keep.
 */
export function savedStore<T>(name: string, initial: T, read: (saved: unknown) => T | null, toSave: (value: T) => unknown = (value) => value): Store<T> {
  const store = createStore(load(name, read) ?? initial);
  store.subscribe(() => saveSoon(name, () => toSave(store.get())));
  return store;
}

/** A name for this place where things are saved. It is as old as what is saved here, and another place has another one. */
export function savedId(): string {
  const saved = loadSaved('id');
  if (typeof saved === 'string' && saved) return saved;
  const id = crypto.randomUUID();
  write('id', JSON.stringify(id), Infinity); // At once, because others know it from now on.
  return id;
}

// Not there in a test without a window.
if (typeof addEventListener === 'function') {
  addEventListener('pagehide', () => {
    for (const save of [...unsaved.values()]) save();
  });
}
