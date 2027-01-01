import { flushSync } from 'react-dom';
import { focusedPane } from '../panes/tree.ts';
import { currentLayout } from '../panes/workspace.ts';
import { screen } from '../theme/screen.ts';

/** Draws what just changed, so that the new elements can take the focus. Not for use while drawing. */
export const drawNow = () => flushSync(() => {});

export const tabElement = (tabId: string) => document.getElementById(`tab-${tabId}`);
export const panelElement = (tabId: string) => document.getElementById(`panel-${tabId}`);

/** Focuses the shown tab of the focused pane. */
export function focusTab() {
  drawNow();
  tabElement(focusedPane(currentLayout()).active)?.focus();
}

/** Focuses what you would use first in a tab: its text box, or else the tab itself. */
export function focusInside(tabId: string) {
  drawNow();
  // With fingers no field gets the focus by itself: the keyboard would cover what there is to read.
  const box = screen.get().isTouch ? document.querySelector<HTMLElement>('.phonebar h1') : panelElement(tabId)?.querySelector<HTMLElement>('[data-first]');
  (box ?? tabElement(tabId))?.focus({ preventScroll: true });
}

/** For a button that goes away with what it does. What this returns gives the focus to its page then, unless it went elsewhere. */
export function holdFocus(button: HTMLElement): () => void {
  const page = button.closest<HTMLElement>('.scroll');
  const hadFocus = document.activeElement === button;
  return () => {
    if (hadFocus && (document.activeElement === button || document.activeElement === document.body)) page?.focus({ preventScroll: true });
  };
}

/**
 * Shows a dialog over everything and returns what closes it. Closing gives the focus back to who had it, but Chromium
 * leaves the caret in the dialog when that goes away at once, and then nothing that is typed arrives.
 */
export function showOver(dialog: HTMLDialogElement): () => void {
  const before = document.activeElement;
  const field = before instanceof HTMLTextAreaElement || (before instanceof HTMLInputElement && isEditingText()) ? before : null;
  const range = [field?.selectionStart ?? null, field?.selectionEnd ?? null] as const;
  const { anchorNode, anchorOffset, focusNode, focusOffset } = getSelection()!;
  dialog.showModal();
  // On a touch screen a field that gets the focus by itself brings the keyboard over what there is to read. Find is about writing.
  if (screen.get().isTouch && !dialog.matches('.finder') && isEditingText()) {
    dialog.tabIndex = -1;
    dialog.focus();
  }
  return () => {
    if (!dialog.open) return;
    dialog.close();
    if (document.activeElement !== before) return;
    if (field) field.setSelectionRange(...range);
    else if (isEditingText() && anchorNode?.isConnected && focusNode?.isConnected) getSelection()!.setBaseAndExtent(anchorNode, Math.min(anchorOffset, lengthOf(anchorNode)), focusNode, Math.min(focusOffset, lengthOf(focusNode)));
  };
}
const lengthOf = (node: Node) => node.nodeValue?.length ?? node.childNodes.length;

/** Whether keys such as Command Z belong to a text box. */
export const isEditingText = () => document.activeElement?.matches('textarea, [contenteditable=true], input:not([type=range], [type=file], [type=checkbox])') ?? false;

/** Whether the user is typing in a tab: a message, a file, a terminal or a web page. */
export const isWritingInTab = () => (isEditingText() || !!document.activeElement?.matches('.webbody')) && !!document.activeElement!.closest('.content');

/** After a command or the pane keys: who was typing in a tab can go on typing in the one that shows now. */
export const focusBack = (wasWriting: boolean) => (wasWriting ? focusInside(focusedPane(currentLayout()).active) : focusTab());

const TABBABLE = 'a[href], button, input, textarea, [contenteditable=true], [tabindex]';

const tabbable = (root: Element | null | undefined) =>
  [...(root?.querySelectorAll<HTMLElement>(TABBABLE) ?? [])].filter(
    (one) => one.tabIndex >= 0 && !one.hasAttribute('disabled') && !one.closest('[inert]') && one.checkVisibility({ visibilityProperty: true }),
  );

/**
 * Tab goes through the panes as they look: the tabs of a pane, what is in it, then the next pane.
 * In the page the contents are elsewhere (see styles/panes.css), so the browser's own order is wrong.
 * In a dialog it stays inside: the browser itself stops at the last button.
 */
export function moveThroughPanes(event: KeyboardEvent) {
  const dialog = [...document.querySelectorAll('dialog:modal')].at(-1);
  if (dialog) return moveThrough(tabbable(dialog), event);
  const work = document.getElementById('work')!;
  const panes = [...work.querySelectorAll<HTMLElement>('.pane:not([inert])')].sort(
    (a, b) => a.offsetLeft - b.offsetLeft || a.offsetTop - b.offsetTop,
  );
  const order = [
    ...tabbable(document.getElementById('rail')),
    ...tabbable(document.getElementById('side')),
    ...panes.flatMap((pane) => [
      ...tabbable(pane),
      ...tabbable(work.querySelector(`.content[data-pane="${pane.dataset.pane}"]:not(.behind)`)),
    ]),
    ...[...work.querySelectorAll<HTMLElement>('.split')],
    ...tabbable(document.querySelector('.snack.on')),
    ...tabbable(document.querySelector('.connection')),
  ];
  if (order.includes(document.activeElement as HTMLElement)) moveThrough(order, event);
}

/** Round and round. From elsewhere it begins at the first, or at the last. */
function moveThrough(order: HTMLElement[], event: KeyboardEvent) {
  const at = order.indexOf(document.activeElement as HTMLElement);
  event.preventDefault();
  order.at(event.shiftKey ? Math.max(at, 0) - 1 : (at + 1) % order.length)?.focus();
}
