import { flushSync } from 'react-dom';
import { focusedPane } from '../panes/tree.ts';
import { currentLayout } from '../panes/workspace.ts';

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
  const box = panelElement(tabId)?.querySelector<HTMLElement>('[data-first]');
  (box ?? tabElement(tabId))?.focus({ preventScroll: true });
}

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
 */
export function moveThroughPanes(event: KeyboardEvent) {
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
  const at = order.indexOf(document.activeElement as HTMLElement);
  if (at === -1) return;
  event.preventDefault();
  order.at((at + (event.shiftKey ? -1 : 1)) % order.length)!.focus();
}
