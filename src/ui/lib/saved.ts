import { createStore, type Store } from './store.ts';

const SAVE_AFTER = 250;
/** Before each name on a page from another device, whose address can have been that of something else, which keeps things there too. */
const PREFIX = 'puffin:';
const keyOf = (name: string) => (typeof window !== 'undefined' && window.puffin?.afar ? PREFIX + name : name);
/** After this nothing is saved any more: the device was removed, and what was still to come may not bring anything back. */
let isOver = false;
/** The device that this page is. Null when nobody said so, as in Puffin's own window. */
let own: string | null = null;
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
    if (!isOver && isStillOwn()) localStorage.setItem(keyOf(name), text);
    return true;
  } catch {
    return false; // Full.
  }
}

export function forgetSaved(name: string) {
  clearTimeout(timers.get(name));
  unsaved.delete(name);
  localStorage.removeItem(keyOf(name));
}

/** What a page proves itself with, beside its cookie (src/web/proof.ts). */
const PROOF = 'puffin-proof';
/** Which device the browser is paired as, for all its tabs. */
const DEVICE = 'puffin-device';
const savedKeys = () => Object.keys(localStorage).filter((key) => key.startsWith(PREFIX) || key === PROOF || key === DEVICE);

export function keepDevice(deviceId: string) {
  localStorage.setItem(DEVICE, deviceId);
  own = deviceId;
}

/** False once another tab removed this device, or added the browser again as another one. Then what is saved here is of that one. */
export const isStillOwn = () => own === null || localStorage.getItem(DEVICE) === own;

/** All that a page from another device kept, and nothing of anybody else. */
export function forgetPageSaves() {
  isOver = true;
  for (const timer of timers.values()) clearTimeout(timer);
  unsaved.clear();
  savedKeys().forEach((key) => localStorage.removeItem(key));
}

/**
 * For a page that hears that its device was removed. A tab that slept through that can hear it after the browser was added again in another tab,
 * and then nothing here is its own any more: it only stops saving.
 */
export function forgetRemoved(deviceId: string) {
  const now = localStorage.getItem(DEVICE);
  if (now !== null && now !== deviceId) isOver = true;
  else forgetPageSaves();
}

/** What was saved under this name, or undefined. */
export function loadSaved(name: string): unknown {
  try {
    const text = localStorage.getItem(keyOf(name));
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

const isNamed = (one: unknown): one is { id: string } => typeof one === 'object' && one !== null && typeof (one as { id?: unknown }).id === 'string';
/** Its parts by name: of a record, or of a list of texts or of things with an id. Null for anything else. */
function partsOf(value: unknown): Map<string, unknown> | null {
  if (Array.isArray(value)) return value.every((one) => typeof one === 'string' || isNamed(one)) ? new Map(value.map((one: string | { id: string }) => [typeof one === 'string' ? one : one.id, one])) : null;
  return typeof value === 'object' && value !== null ? new Map(Object.entries(value)) : null;
}

/** What is saved now, with what changed here since `before`, part by part. */
export function merged(before: unknown, now: unknown, saved: unknown): unknown {
  const [old, mine, theirs] = [partsOf(before), partsOf(now), partsOf(saved)];
  if (!old || !mine || !theirs || Array.isArray(now) !== Array.isArray(saved)) return now;
  for (const name of old.keys()) if (!mine.has(name)) theirs.delete(name);
  for (const [name, part] of mine) if (!old.has(name) || JSON.stringify(old.get(name)) !== JSON.stringify(part)) theirs.set(name, part);
  return Array.isArray(now) ? [...theirs.values()] : Object.fromEntries(theirs);
}

/**
 * For a record by chat or the like, or a list. On another device several tabs share one storage, and each has its own copy of this. So one writes only
 * the parts that changed in it, and what another tab saved meanwhile stays.
 */
export function sharedStore<T>(name: string, initial: T, read: (saved: unknown) => T | null, toSave: (value: T) => unknown = (value) => value): Store<T> {
  if (typeof window === 'undefined' || !window.puffin?.afar) return savedStore(name, initial, read, toSave);
  const store = createStore(load(name, read) ?? initial);
  let before = toSave(store.get());
  store.subscribe(() => {
    let now = before;
    saveSoon(name, () => merged(before, (now = toSave(store.get())), loadSaved(name)), { onDone: (fits) => fits && (before = now) });
  });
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
