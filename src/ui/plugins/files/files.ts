import type { files as contract } from '../../../plugins/files/contract.ts';
import { toProblem, visible, type Place } from '../../../protocol/index.ts';
import { isRecord, isTextList } from '../../lib/check.ts';
import { savedStore } from '../../lib/saved.ts';
import { createStore } from '../../lib/store.ts';
import { drawNow, focusInside } from '../../lib/focus.ts';
import { openTab, retarget, workspace, type Tab } from '../../panes/workspace.ts';
import { say, showSnack } from '../../shell/state.ts';
import { keepFor, keptOf } from '../kept.ts';
import { linkTo, sharedTopic } from '../link.ts';
import { placeKey, readPlace } from '../where.ts';

export const link = linkTo<typeof contract>('files');
export const folders = sharedTopic(link, 'folder');

export const FILE = 'files.file';
/** A tab with a file is about its place and its path. */
export const aboutFile = (place: Place, path: string) => `${placeKey(place)}/${path}`;
export const readFile = readPlace;

export const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1);
export const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));
export const inFolder = (folder: string, name: string) => (folder ? `${folder}/${name}` : name);

/** Where a tab has to go as soon as it can. */
export interface Goal {
  about: string;
  /** Counts from 1. */
  line: number;
  matches: [from: number, to: number][];
}
export const goal = createStore<Goal | null>(null);

export function openFile(place: Place, path: string, line?: Omit<Goal, 'about'>): Tab {
  const about = aboutFile(place, path);
  const tab = openTab(FILE, about);
  if (line) goal.set({ about, ...line });
  return tab;
}

// ---- The list ----

/** Folders that are open, by place and path. The top of a place is open unless it is in `shut`. */
export const openFolders = savedStore<{ open: string[]; shut: string[] }>('folders', { open: [], shut: [] }, (saved) =>
  isRecord(saved) && isTextList(saved.open) && isTextList(saved.shut) ? { open: saved.open, shut: saved.shut } : null,
);

const flip = (all: string[], one: string) => (all.includes(one) ? all.filter((other) => other !== one) : [...all, one]);
export const toggleFolder = (key: string, isTop: boolean) =>
  openFolders.set((now) => (isTop ? { ...now, shut: flip(now.shut, key) } : { ...now, open: flip(now.open, key) }));

export function openFolder(place: Place, path: string) {
  const key = aboutFile(place, path);
  if (path && !openFolders.get().open.includes(key)) toggleFolder(key, false);
}

/** The text box for a name in the list: of something new in a folder, or of what is there. */
export type Naming = { place: Place; path: string; what: 'file' | 'folder' | 'rename' };
export const naming = createStore<Naming | null>(null);

export function startNaming(now: Naming) {
  if (now.what !== 'rename') openFolder(now.place, now.path);
  naming.set(now);
}

const told = (error: unknown) => {
  const { message, fix } = toProblem(error);
  showSnack([message, fix].filter(Boolean).join(' '));
  return false;
};

/** Gives it this name. False when that could not be; the user has heard why. */
export async function finishNaming({ place, path, what }: Naming, name: string): Promise<boolean> {
  try {
    if (what === 'rename') {
      await rename(place, path, inFolder(folderOf(path), name));
      return true;
    }
    const to = inFolder(path, name);
    if (what === 'folder') {
      await link.call('makeFolder', { place, path: to });
      openFolder(place, to);
      return true;
    }
    await link.call('write', { place, path: to, text: '', version: null });
    focusInside(openFile(place, to).id);
    return true;
  } catch (error) {
    return told(error);
  }
}

/** The open tabs of this file, or of what is in this folder. */
const tabsUnder = (place: Place, path: string) => {
  const about = aboutFile(place, path);
  return workspace.get().tabs.filter((tab) => tab.kind === FILE && (tab.about === about || tab.about?.startsWith(`${about}/`)));
};

/** Its tabs go along, with what was not saved. */
async function rename(place: Place, path: string, to: string) {
  await link.call('move', { place, path, to });
  for (const { id, about } of tabsUnder(place, path)) {
    const next = aboutFile(place, to) + about!.slice(aboutFile(place, path).length);
    keepFor(FILE, next, keptOf(FILE, about!));
    keepFor(FILE, about!, undefined);
    retarget(id, next);
  }
}

export async function remove(place: Place, path: string) {
  try {
    const { undo } = await link.call('remove', { place, path });
    const name = visible(nameOf(path));
    showSnack(`${name} is removed.`, { name: `Bring back “${name}”`, run: () => void link.call('bringBack', { undo }).then(() => say(`${name} is back`), told) });
    return true;
  } catch (error) {
    return told(error);
  }
}

const COMES_WITHIN = 1000;

/** Puts the focus on a row of the list. One that is new comes a moment later, and then only gets it when nothing else took it. */
export function focusRow(place: Place, path: string) {
  const list = document.getElementById('side')!;
  const find = () => list.querySelector<HTMLElement>(`[data-file="${CSS.escape(aboutFile(place, path))}"]`);
  drawNow();
  const row = find();
  if (row) return row.focus();
  const watcher = new MutationObserver(() => {
    const row = find();
    if (!row) return;
    watcher.disconnect();
    if (document.activeElement === document.body) row.focus();
  });
  watcher.observe(list, { childList: true, subtree: true });
  setTimeout(() => watcher.disconnect(), COMES_WITHIN);
}
