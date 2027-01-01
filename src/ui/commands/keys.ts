import type { ClientState } from '../../protocol/index.ts';
import { focusBack, focusTab, isEditingText, isWritingInTab, moveThroughPanes, tabElement } from '../lib/focus.ts';
import { focusedPane, push, resizePane, type Edge } from '../panes/tree.ts';
import { activeTab, area, currentLayout, focusNeighbour, setLayout } from '../panes/workspace.ts';
import { closeMenu, openPalette, paletteOpen, paneKeys, say, showSnack, side, undo, undos } from '../shell/state.ts';
import { onAsksKey, onInboxKey } from '../inbox/keys.ts';
import { pluginsOn } from '../plugins/registry.ts';
import { titleOf } from '../tabs/kinds.tsx';
import { cancelDrag, isDragging } from '../panes/drag.ts';
import { allCommands, commands, run } from './commands.ts';
import { IS_MAC, isPrefix, recorder } from './prefix.ts';

export const PALETTE_KEY = IS_MAC ? 'Command K' : 'Control K';

interface KeyHelp {
  keys: string;
  does: string;
  /** How the strip at the bottom names it. Keys without this are only listed in Settings. */
  short?: string;
}

/** For the strip and for Settings. The keys of single letters are the ones in commands.ts. */
const PANE_KEYS: KeyHelp[] = [
  { keys: '← ↑ ↓ →', does: 'Go to another pane', short: 'Move' },
  { keys: 'Shift + arrow', does: 'Push the tab to a side', short: 'Push tab' },
  { keys: IS_MAC ? 'Option + arrow' : 'Alt + arrow', does: 'Resize the pane', short: 'Resize' },
  { keys: '| -', does: 'Split to the right, or down', short: 'Split' },
  { keys: 'Z', does: 'Zoom the pane, or go back', short: 'Zoom' },
  { keys: '=', does: 'Make panes equal', short: 'Equal' },
  { keys: '[ ]', does: 'Previous or next tab', short: 'Tabs' },
  { keys: 'X', does: 'Close the tab', short: 'Close' },
  { keys: 'I', does: 'Inbox', short: 'Inbox' },
  { keys: 'Q', does: 'What this chat asks', short: 'Questions' },
  { keys: 'G', does: 'Choose the branch to go on with', short: 'Branch' },
  { keys: 'C', does: 'New chat', short: 'New chat' },
  { keys: 'S', does: 'Show or hide the sidebar', short: 'Sidebar' },
  { keys: 'Esc', does: 'Leave pane keys', short: 'Done' },
];

/** Those of plugins stand before the sidebar. */
export function paneKeysOf(state: Pick<ClientState, 'plugins'>): KeyHelp[] {
  const added = pluginsOn(state).flatMap(({ manifest }) =>
    manifest.commands.flatMap(({ name, paneKey }) => (paneKey ? [{ keys: paneKey.toUpperCase(), does: name, short: manifest.name }] : [])),
  );
  return [...PANE_KEYS.slice(0, -2), ...added, ...PANE_KEYS.slice(-2)];
}

export const WINDOW_KEYS: KeyHelp[] = [
  { keys: IS_MAC ? 'Command + - 0' : 'Control + - 0', does: 'Zoom in, zoom out, actual size' },
  { keys: IS_MAC ? 'Command Z' : 'Control Z', does: 'Take back what you removed, when you are not typing' },
  { keys: IS_MAC ? 'Command S' : 'Control S', does: 'Save a file' },
  { keys: IS_MAC ? 'Command F' : 'Control F', does: 'Find in the open file' },
  { keys: 'Escape, then Tab', does: 'Leave the editor of a file, where Tab indents' },
  { keys: 'Space, Delete', does: 'In Git: tick a file for the next commit, or discard its changes' },
  { keys: 'F6', does: 'Next part of the window' },
  { keys: 'Enter', does: 'Send a message' },
  { keys: 'Shift + Enter', does: 'New line in a message' },
  { keys: 'Shift + Tab', does: 'In a message: the next mode, but never full access' },
  { keys: 'F2', does: 'Rename a chat in the sidebar' },
  { keys: 'Delete', does: 'Close a tab, or remove a chat in the sidebar' },
];

/** They work while the list or a card of the Inbox has the focus, and never while typing. The answers also work on a card above a reply box. */
export const INBOX_KEYS: KeyHelp[] = [
  { keys: 'J K', does: 'Next or previous' },
  { keys: 'A', does: 'Allow once' },
  { keys: 'D', does: 'Do not allow' },
  { keys: '1 – 9', does: 'Choose that answer' },
  { keys: 'R', does: 'Reply, or write your own answer' },
  { keys: 'L', does: 'Later' },
  { keys: 'O', does: 'Open its chat' },
  { keys: 'Esc', does: 'Back to the list' },
];

export const EDGE_KEYS: Record<string, Edge> = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'top', ArrowDown: 'bottom' };

const PUSHED = {
  split: 'Split. The tab has its own pane now.',
  joined: 'Moved into the next pane.',
  small: 'This pane is too small to split.',
  none: 'Open a second tab first, then you can split.',
};

/** Whether the user was typing in a tab when the pane keys came on. */
let wasWriting = false;

function setPaneKeys(on: boolean) {
  if (on) wasWriting = isWritingInTab();
  closeMenu();
  paneKeys.set(on);
  say(on ? 'Pane keys on. Arrow keys move, Shift and arrow pushes the tab, Escape stops.' : 'Pane keys off');
}

/** The key that was pressed last: where, and whether it was for Puffin. */
let pressed: { target: EventTarget | null; isOurs: boolean } = { target: null, isOurs: false };

/** For Puffin alone. A terminal and an editor also listen to a key whose default is prevented. */
function take(event: KeyboardEvent) {
  event.preventDefault();
  event.stopPropagation();
  pressed.isOurs = true;
}

/** A key that is held does not go on in the text that it opened. Tab does go on from field to field. */
const isLeftOver = ({ repeat, key, target }: KeyboardEvent) => repeat && (pressed.isOurs || (key !== 'Tab' && target !== pressed.target && isEditingText()));

function onPaneKey(event: KeyboardEvent) {
  take(event);
  if (['Shift', 'Alt', 'Control', 'Meta'].includes(event.key)) return;
  if (event.key === 'Escape' || event.key === 'Enter') {
    setPaneKeys(false);
    return focusBack(wasWriting);
  }
  const edge = EDGE_KEYS[event.key];
  const layout = currentLayout();
  let said = '';
  if (edge && event.shiftKey) {
    const pushed = push(layout, edge, area.get());
    setLayout(pushed.layout);
    said = PUSHED[pushed.result];
    if (pushed.result === 'small' || pushed.result === 'none') showSnack(said);
  } else if (edge && event.altKey) {
    const resized = resizePane(layout, focusedPane(layout).id, edge, area.get());
    if (resized) setLayout(resized);
    else showSnack('There is no divider in that direction.');
  } else if (edge) {
    focusNeighbour(edge);
  } else {
    const command = allCommands().find(({ key }) => key === event.key.toUpperCase());
    if (!command) return;
    if (command.cannot) {
      say(command.cannot);
      return showSnack(command.cannot);
    }
    if (command.leaves) setPaneKeys(false);
    run(command);
    if (command.leaves) return;
  }
  focusTab();
  say(said || titleOf(activeTab()));
}

/** F6 goes round the rail, the sidebar, the panes and the title bar. */
function nextPart(event: KeyboardEvent) {
  const rail = document.getElementById('rail')!;
  const list = document.getElementById('side')!;
  const parts = [
    () => rail.querySelector<HTMLElement>('[tabindex="0"]'),
    () => (side.get().isOpen ? list.querySelector<HTMLElement>('button, input, [data-first]') : null),
    () => tabElement(activeTab().id),
    () => document.querySelector<HTMLElement>('.snack.on button, .connection:not(.covered) button'),
  ];
  const at = rail.contains(document.activeElement) ? 0 : list.contains(document.activeElement) ? 1 : document.activeElement?.closest('.snack, .connection') ? 3 : 2;
  for (const step of event.shiftKey ? [3, 2, 1] : [1, 2, 3]) {
    const next = parts[(at + step) % parts.length]!();
    if (next) return next.focus();
  }
}

const ZOOM_KEYS: Record<string, string> = { '=': 'zoom-in', '+': 'zoom-in', '-': 'zoom-out', '0': 'actual-size' };

/** For the menu bar and its keys. The focus stays where it is. */
export const runById = (id: string) => commands().find((command) => command.id === id)?.run();

/** A text in which Tab indents (`tab`), or a terminal, which gets nearly every key (`all`). */
const ownKeys = ({ target }: Event) => (target as Element).closest<HTMLElement>('[data-own-keys]')?.dataset.ownKeys;
/** Escape, and Tab leaves such a text after all. */
let wasEscape = false;

function onKeyDown(event: KeyboardEvent) {
  const own = ownKeys(event);
  const isLeaving = wasEscape;
  if (event.key !== 'Shift') wasEscape = event.key === 'Escape';
  if (!event.repeat) pressed = { target: event.target, isOurs: false };
  const record = recorder.get();
  if (record) {
    take(event);
    return record.take(event);
  }
  const key = event.key.toLowerCase();
  const hasMainKey = IS_MAC ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  const zoomCommand = window.puffin.here.zoom && hasMainKey && !event.altKey && ZOOM_KEYS[key];
  if (zoomCommand) {
    take(event);
    return runById(zoomCommand);
  }
  const hasPrefix = isPrefix(event);
  if (isLeftOver(event) && (hasPrefix || !paneKeys.get())) return take(event);
  if (key === 'k' && hasMainKey && !event.altKey && !event.shiftKey && !isDragging()) {
    take(event);
    if (paletteOpen.get()) return paletteOpen.set(false);
    closeMenu();
    paneKeys.set(false);
    return openPalette();
  }
  if (paletteOpen.get()) return;
  if (event.key === 'Escape' && isDragging()) {
    take(event);
    return cancelDrag();
  }
  if (key === 'z' && hasMainKey && !event.altKey && !event.shiftKey && !isEditingText() && undos.get().length) {
    event.preventDefault();
    return undo();
  }
  if (hasPrefix) {
    const isOn = paneKeys.get();
    setPaneKeys(!isOn);
    if (!isOn || own !== 'all') return take(event);
    pressed.isOurs = true; // Twice sends it to the terminal, once.
    return;
  }
  if (paneKeys.get()) return onPaneKey(event);
  if (own === 'all') return;
  // A menu and a dialog have keys of their own.
  if (!document.querySelector('dialog[open], [role=menu]') && (onInboxKey(event) || onAsksKey(event))) return take(event);
  if (event.key === 'F6') {
    event.preventDefault();
    nextPart(event);
  } else if (event.key === 'Tab' && !event.ctrlKey && !event.altKey && !event.metaKey && !event.defaultPrevented) {
    // In a message, Shift and Tab is the next mode. Tab and F6 still leave it, both ways round.
    if (event.shiftKey && (event.target as Element).matches('[data-mode-keys]')) return;
    if (own === 'tab' && !isLeaving) return;
    moveThroughPanes(event);
  }
}

/** Keys that work everywhere in the window. */
export function listenToKeys() {
  // Before the elements themselves, so that pane keys do not type.
  document.addEventListener('keydown', onKeyDown, { capture: true });
  window.puffin.onMenu(runById);
  document.addEventListener('pointerdown', () => paneKeys.set(false), { capture: true });
}
