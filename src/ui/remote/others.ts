import type { Other } from '../../protocol/index.ts';
import { createStore } from '../lib/store.ts';

/** The Puffins on other Macs. Only the window on this Mac knows them. */
export const others = createStore<Other[]>([]);

export function followOthers() {
  if (window.puffin.here.mac === null) window.puffin.others((all) => others.set(all));
}

/** The dialog that is open: the one that connects, or the one that asks before a Mac is forgotten. */
export const asked = createStore<'connect' | { forget: Other } | null>(null);
