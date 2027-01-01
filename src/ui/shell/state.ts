import { useMemo } from 'react';
import type { ClientState } from '../../protocol/index.ts';
import { engineState, useEngine } from '../client.ts';
import type { IconName } from '../icons/icons.ts';
import { iconNamed } from '../icons/named.ts';
import { isRecord, isTextList } from '../lib/check.ts';
import { savedStore } from '../lib/saved.ts';
import { createStore, useStore } from '../lib/store.ts';
import { nameIn, pluginsOn } from '../plugins/registry.ts';
import { arrangement, useArrangement } from '../theme/arrangement.ts';
import { inOrder, type Arrangement } from '../theme/layout.ts';

// Small pieces of state that belong to the window as a whole.

export interface Category {
  id: string;
  name: string;
  icon: IconName;
  /** At the bottom of the rail. */
  isLast?: boolean;
  /** Not in the rail while another one is shown. The palette still has it. */
  isHidden?: boolean;
}

const INBOX: Category = { id: 'inbox', name: 'Inbox', icon: 'inbox' };
const CHATS: Category = { id: 'chats', name: 'Projects and chats', icon: 'forum' };
const PLUGINS: Category = { id: 'plugins', name: 'Plugins', icon: 'extension' };
const SETTINGS: Category = { id: 'settings', name: 'Settings', icon: 'settings', isLast: true };

/** What is in the rail now, from the top. */
export const categoriesOf = (state: Pick<ClientState, 'plugins'>, order: Pick<Arrangement, 'rail' | 'hidden'> = arrangement()): Category[] =>
  inOrder([
    INBOX,
    CHATS,
    ...pluginsOn(state)
      .flatMap(({ id, manifest, half }) => manifest.categories.filter((one) => half.sidebars[one.id]).map((one) => ({ ...one, id: nameIn(id, one.id), icon: iconNamed(one.icon) })))
      .sort((a, b) => a.order - b.order),
    PLUGINS,
    SETTINGS,
  ], order);

interface Side {
  /** Can be of a plugin that is off. Then the chats are shown. */
  category: string;
  isOpen: boolean;
  /** Projects whose chats are folded away. */
  shut: string[];
  /** The branches of the open chat do not stand below it. One choice for all chats. */
  hidesBranches?: boolean;
}

/** At first launch the sidebar is hidden, because there is nothing to choose yet. */
export const side = savedStore<Side>('side', { category: 'chats', isOpen: false, shut: [] }, (saved) => {
  if (!isRecord(saved) || typeof saved.isOpen !== 'boolean' || !isTextList(saved.shut)) return null;
  return { category: typeof saved.category === 'string' ? saved.category : 'chats', isOpen: saved.isOpen, shut: saved.shut, hidesBranches: saved.hidesBranches === true };
});

const shownOf = (all: Category[], id: string) => all.find((one) => one.id === id) ?? CHATS;

export function useCategories() {
  const plugins = useEngine((state) => state.plugins);
  const { category, isOpen } = useStore(side);
  const { rail, hidden } = useArrangement();
  const all = useMemo(() => categoriesOf({ plugins }, { rail, hidden }), [plugins, rail, hidden]);
  return { all, shown: shownOf(all, category), isOpen };
}

/** Shows a category. Choosing the one that is shown hides the sidebar. */
export const chooseCategory = (category: string) =>
  side.set((now) => ({ ...now, category, isOpen: !now.isOpen || shownOf(categoriesOf(engineState()), now.category).id !== category }));

export const toggleSide = () => side.set((now) => ({ ...now, isOpen: !now.isOpen }));

/** Goes up each time a list is asked for, so that a phone, which shows one thing at a time, can show it. */
export const listAsked = createStore(0);

export const showSide = (category: string) => {
  side.set((now) => ({ ...now, category, isOpen: true }));
  listAsked.set((now) => now + 1);
};

export const toggleBranches = () => side.set((now) => ({ ...now, hidesBranches: !now.hidesBranches }));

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
  | { text: string; sub?: string | null; /** How much of something is used, each with a bar. */ uses?: { text: string; percent: number }[]; icon?: IconName; checked?: boolean; cannot?: string | null; /** For a list that can grow while it is open. */ id?: string; /** Takes it away, with a button of its own beside it. */ shut?: () => void; /** How much waits there. */ count?: number; run: () => void };

interface Menu {
  anchor: HTMLElement;
  /** Where it opens when the anchor is much larger than what it is about, such as a terminal. */
  at?: { x: number; y: number } | undefined;
  /** It answers what an agent asks, so a second Enter or click, right after it opened, chooses nothing. */
  isAnswer?: boolean | undefined;
  label: string;
  /** A function is asked again when the engine finds another agent. */
  items: MenuItem[] | (() => MenuItem[]);
}

export const menu = createStore<Menu | null>(null);

export const openMenu = (anchor: HTMLElement, label: string, items: Menu['items'], at?: Menu['at'], isAnswer?: boolean) => menu.set({ anchor, label, items, at, isAnswer });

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

/** A project that the user wants to remove, and in which something still goes on. */
export interface LeavingProject {
  projectId: string;
  name: string;
  /** In sentences. */
  goesOn: string[];
  /** Something of it stops, and does not only wait. */
  stops: boolean;
  /** Moves the focus, once the project really goes. */
  leave: () => void;
}

export const leavingProject = createStore<LeavingProject | null>(null);

/** Something that can be taken back. */
export interface Undo {
  /** As a command: "Bring back “Fix the date”". */
  name: string;
  run: () => void;
  /** For a button that does something else, such as "Show": its word. It takes nothing back, so no key reaches it. */
  label?: string;
  /** Chats that can come back this way. What belongs to them stays until then. */
  chatIds?: string[];
  /** The project that they come back with. */
  projectId?: string;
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
  if (undo && !undo.label) undos.set((now) => [...now, undo].slice(-UNDOS));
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
