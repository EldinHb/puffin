import { createStore } from '../lib/store.ts';
import { forgetSaved, loadSaved, saveSoon } from '../lib/saved.ts';

// What tabs of plugins keep, such as a draft and how far they were scrolled. Each has a place of its
// own, so that a large one does not slow down or push out the others.

/** Characters. The browser gives all that is saved about five million, and the layout and the chats need room too. */
const LARGEST = 1_000_000;

const nameOf = (kind: string, about: string) => `tab:${kind}:${about}`;
const values = new Map<string, unknown>();
/** The tabs whose value did not fit. */
export const tooLarge = createStore<ReadonlySet<string>>(new Set());

const listeners = new Set<() => void>();
/** Hears every change of what is kept. */
export const onKept = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const tell = () => listeners.forEach((listener) => listener());

export function keptOf(kind: string, about: string): unknown {
  const name = nameOf(kind, about);
  if (!values.has(name)) values.set(name, loadSaved(name));
  return values.get(name);
}

export function keepFor(kind: string, about: string, value: unknown) {
  const name = nameOf(kind, about);
  if (value === undefined) {
    values.set(name, undefined);
    forgetSaved(name);
    tell();
    return setFits(name, true);
  }
  values.set(name, value);
  tell();
  saveSoon(name, () => value, { most: LARGEST, onDone: (fits) => setFits(name, fits) });
}

export const isTooLarge = (all: ReadonlySet<string>, kind: string, about: string) => all.has(nameOf(kind, about));

const setFits = (name: string, fits: boolean) =>
  tooLarge.set((now) => (now.has(name) !== fits ? now : fits ? new Set([...now].filter((one) => one !== name)) : new Set([...now, name])));
