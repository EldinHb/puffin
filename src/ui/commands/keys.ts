import { focusTab, isEditingText, moveThroughPanes, tabElement } from '../lib/focus.ts';
import { focusedPane, push, resizePane, type Edge } from '../panes/tree.ts';
import { activeTab, area, currentLayout, focusNeighbour, setLayout } from '../panes/workspace.ts';
import { closeMenu, openPalette, paletteOpen, paneKeys, say, showSnack, side, undo, undos } from '../shell/state.ts';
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
export const PANE_KEYS: KeyHelp[] = [
  { keys: '← ↑ ↓ →', does: 'Go to another pane', short: 'Move' },
  { keys: 'Shift + arrow', does: 'Push the tab to a side', short: 'Push tab' },
  { keys: IS_MAC ? 'Option + arrow' : 'Alt + arrow', does: 'Resize the pane', short: 'Resize' },
  { keys: '| -', does: 'Split to the right, or down', short: 'Split' },
  { keys: 'Z', does: 'Zoom the pane, or go back', short: 'Zoom' },
  { keys: '=', does: 'Make panes equal', short: 'Equal' },
  { keys: '[ ]', does: 'Previous or next tab', short: 'Tabs' },
  { keys: 'X', does: 'Close the tab', short: 'Close' },
  { keys: 'C', does: 'New chat', short: 'New chat' },
  { keys: 'S', does: 'Show or hide the sidebar', short: 'Sidebar' },
  { keys: 'Esc', does: 'Leave pane keys', short: 'Done' },
];

export const WINDOW_KEYS: KeyHelp[] = [
  { keys: IS_MAC ? 'Command + - 0' : 'Control + - 0', does: 'Zoom in, zoom out, actual size' },
  { keys: IS_MAC ? 'Command Z' : 'Control Z', does: 'Take back what you removed, when you are not typing' },
  { keys: 'F6', does: 'Next part of the window' },
  { keys: 'Enter', does: 'Send a message' },
  { keys: 'Shift + Enter', does: 'New line in a message' },
  { keys: 'Shift + Tab', does: 'In a message: the next mode, but never full access' },
  { keys: 'F2', does: 'Rename a chat in the sidebar' },
  { keys: 'Delete', does: 'Close a tab, or remove a chat in the sidebar' },
];

export const EDGE_KEYS: Record<string, Edge> = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'top', ArrowDown: 'bottom' };

const PUSHED = {
  split: 'Split. The tab has its own pane now.',
  joined: 'Moved into the next pane.',
  small: 'This pane is too small to split.',
  none: 'Open a second tab first, then you can split.',
};

function setPaneKeys(on: boolean) {
  closeMenu();
  paneKeys.set(on);
  say(on ? 'Pane keys on. Arrow keys move, Shift and arrow pushes the tab, Escape stops.' : 'Pane keys off');
}

function onPaneKey(event: KeyboardEvent) {
  if (['Shift', 'Alt', 'Control', 'Meta'].includes(event.key)) return;
  event.preventDefault();
  event.stopPropagation();
  if (event.key === 'Escape' || event.key === 'Enter') {
    setPaneKeys(false);
    return focusTab();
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
    () => (side.get().isOpen ? list.querySelector<HTMLElement>('button, input') : null),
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

function onKeyDown(event: KeyboardEvent) {
  const record = recorder.get();
  if (record) {
    event.preventDefault();
    event.stopPropagation();
    return record.take(event);
  }
  const key = event.key.toLowerCase();
  const hasMainKey = IS_MAC ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  const zoomCommand = hasMainKey && !event.altKey && ZOOM_KEYS[key];
  if (zoomCommand) {
    event.preventDefault();
    return runById(zoomCommand);
  }
  if (key === 'k' && hasMainKey && !event.altKey && !event.shiftKey && !isDragging()) {
    event.preventDefault();
    if (paletteOpen.get()) return paletteOpen.set(false);
    closeMenu();
    paneKeys.set(false);
    return openPalette();
  }
  if (paletteOpen.get()) return;
  if (event.key === 'Escape' && isDragging()) return cancelDrag();
  if (key === 'z' && hasMainKey && !event.altKey && !event.shiftKey && !isEditingText() && undos.get().length) {
    event.preventDefault();
    return undo();
  }
  if (isPrefix(event)) {
    event.preventDefault();
    return setPaneKeys(!paneKeys.get());
  }
  if (paneKeys.get()) return onPaneKey(event);
  if (event.key === 'F6') {
    event.preventDefault();
    nextPart(event);
  } else if (event.key === 'Tab' && !event.ctrlKey && !event.altKey && !event.metaKey && !event.defaultPrevented) {
    // In a message, Shift and Tab is the next mode. Tab and F6 still leave it, both ways round.
    if (event.shiftKey && (event.target as Element).matches('[data-mode-keys]')) return;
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
