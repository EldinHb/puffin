import type { IconName } from '../icons/icons.ts';
import { isRecord, isTextList } from '../lib/check.ts';
import { savedStore } from '../lib/saved.ts';
import { createStore } from '../lib/store.ts';

// Small pieces of state that belong to the window as a whole.

export const CATEGORIES = [
  { id: 'chats', name: 'Projects and chats', icon: 'forum', isLast: false },
  { id: 'settings', name: 'Settings', icon: 'settings', isLast: true },
] as const satisfies { id: string; name: string; icon: IconName; isLast: boolean }[];

export type CategoryId = (typeof CATEGORIES)[number]['id'];

interface Side {
  category: CategoryId;
  isOpen: boolean;
  /** Projects whose chats are folded away. */
  shut: string[];
}

/** At first launch the sidebar is hidden, because there is nothing to choose yet. */
export const side = savedStore<Side>('side', { category: 'chats', isOpen: false, shut: [] }, (saved) => {
  if (!isRecord(saved) || typeof saved.isOpen !== 'boolean' || !isTextList(saved.shut)) return null;
  const category = CATEGORIES.find((one) => one.id === saved.category);
  return category ? { category: category.id, isOpen: saved.isOpen, shut: saved.shut } : null;
});

/** Shows a category. Choosing the one that is shown hides the sidebar. */
export const chooseCategory = (category: CategoryId) =>
  side.set((now) => ({ ...now, category, isOpen: !now.isOpen || now.category !== category }));

export const toggleSide = () => side.set((now) => ({ ...now, isOpen: !now.isOpen }));

export const showSide = (category: CategoryId) => side.set((now) => ({ ...now, category, isOpen: true }));

export const toggleProject = (id: string) =>
  side.set((now) => ({ ...now, shut: now.shut.includes(id) ? now.shut.filter((one) => one !== id) : [...now.shut, id] }));

// ---- The palette's memory ----

interface Memory {
  /** The last things that were opened or run, newest first. */
  recent: string[];
  /** The hint about Command K goes once it was used. */
  usedPalette: boolean;
}

export const memory = savedStore<Memory>('memory', { recent: [], usedPalette: false }, (saved) =>
  isRecord(saved) && isTextList(saved.recent) ? { recent: saved.recent, usedPalette: saved.usedPalette === true } : null,
);

export const remember = (id: string) =>
  memory.set((now) => ({ ...now, recent: [id, ...now.recent.filter((one) => one !== id)].slice(0, 12) }));

export const paletteOpen = createStore(false);

export function openPalette() {
  memory.set((now) => (now.usedPalette ? now : { ...now, usedPalette: true }));
  paletteOpen.set(true);
}

/** Whether the pane keys are on. */
export const paneKeys = createStore(false);

/** The chat whose title is being changed in the sidebar. */
export const renaming = createStore<string | null>(null);

// ---- Things that float ----

export type MenuItem =
  | { head: string }
  /** `cannot` says why it is there but cannot be chosen now. */
  | { text: string; sub?: string | null; icon?: IconName; checked?: boolean; cannot?: string | null; /** For a list that can grow while it is open. */ id?: string; run: () => void };

interface Menu {
  anchor: HTMLElement;
  label: string;
  /** A function is asked again when the engine finds another agent. */
  items: MenuItem[] | (() => MenuItem[]);
}

export const menu = createStore<Menu | null>(null);

export const openMenu = (anchor: HTMLElement, label: string, items: Menu['items']) => menu.set({ anchor, label, items });

export function closeMenu({ focusBack = false } = {}) {
  const open = menu.get();
  menu.set(null);
  if (focusBack) open?.anchor.focus();
}

export interface OwnBranch {
  repositoryId: string;
  name: string;
}

/** A chat that the user wants to remove, and that has work which is in no branch of the user. */
export interface Removal {
  chatId: string;
  title: string;
  branches: OwnBranch[];
  /** The chat has more than one repository, so a name of a branch says too little. */
  hasMore: boolean;
  /** Moves the focus, once the chat really goes. */
  leave: () => void;
}

export const removal = createStore<Removal | null>(null);

/** Something that can be taken back. */
export interface Undo {
  /** As a command: "Bring back “Fix the date”". */
  name: string;
  run: () => void;
}

/** The last things that can still be taken back, newest last. */
export const undos = createStore<Undo[]>([]);
const UNDOS = 20;

/** Takes back the last thing, or this one. */
export function undo(which = undos.get().at(-1)) {
  if (!which || !undos.get().includes(which)) return;
  forgetUndo(which);
  which.run();
}

/** It was taken back in another way, or cannot be any more. */
export function forgetUndo(which: Undo) {
  undos.set((now) => now.filter((one) => one !== which));
  if (snack.get()?.undo === which) snack.set(null);
}

interface Snack {
  text: string;
  undo: Undo | null;
}

export const snack = createStore<Snack | null>(null);
let snackTimer: ReturnType<typeof setTimeout> | undefined;

const SNACK_TIME = 7000;

/** A short message in the title bar, where it covers nothing. It leaves by itself; what it can undo stays possible. */
export function showSnack(text: string, undo: Undo | null = null) {
  if (undo) undos.set((now) => [...now, undo].slice(-UNDOS));
  snack.set({ text, undo });
  holdSnack(false);
}

/** While the pointer or the focus is on it, it stays. */
export function holdSnack(isHeld: boolean) {
  clearTimeout(snackTimer);
  if (!isHeld) snackTimer = setTimeout(() => snack.set(null), SNACK_TIME);
}

/** Where the damaged database is, until the user closes it. Also after a restart. */
export interface Kept {
  text: string;
  path: string;
}

export const kept = savedStore<Kept | null>('kept', null, (saved) =>
  isRecord(saved) && typeof saved.text === 'string' && typeof saved.path === 'string' ? { text: saved.text, path: saved.path } : null,
);

/** The user closed the message that the disk is nearly full. It comes again when there was room in between. */
export const knowsLowRoom = savedStore('knows-low-room', false, (saved) => (typeof saved === 'boolean' ? saved : null));

/** Read out by a screen reader. */
export const spoken = createStore('');
export const say = (text: string) => spoken.set(text);
