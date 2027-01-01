import { openMenu, type MenuItem } from '../shell/state.ts';
import { createStore } from '../lib/store.ts';
import { screen } from '../theme/screen.ts';
import { focusTab } from '../lib/focus.ts';
import { fits, fitsBeside, moveTo, paneById, paneOfTab, panesOf, shownIn, showTab, splitAt, type Edge, type Layout, type Rect } from './tree.ts';
import { area, currentLayout, setLayout, workspace } from './workspace.ts';

// Dragging a tab. A pane's edge splits it, its middle or its row of tabs takes the tab in, and the
// outer rim splits the whole working area. A preview shows what will happen.
//
// The layout can change during a drag: by a key, by a chat that is removed, by the size of the window.
// The preview then follows. When the tab or the pane under it is gone, the drag ends.

const START_AFTER = 6;
/** So long a finger rests on a tab before it takes it. */
const HOLD = 400;
const STRIP = 42;
const RIM = 18;
/** How far from an edge, as a share of the pane, a drop still splits. */
const EDGE_ZONE = 0.27;

export interface Drop {
  /** Where the preview is, within the working area. */
  rect: Rect;
  /** A pane, or "root" for the whole area. */
  target: string;
  edge?: Edge;
  /** The place in the row of tabs. */
  index?: number;
}

export interface Drag {
  tabId: string;
  x: number;
  y: number;
  drop: Drop | null;
}

/** The tab that is being dragged. Null until the pointer has really moved. */
export const drag = createStore<Drag | null>(null);
export const isDragging = () => drag.get() !== null;

let end: (() => void) | undefined;
export const cancelDrag = () => end?.();

/** Call this when the pointer goes down on a tab. A press without a drag shows the tab. */
export function startDrag(tabId: string, from: PointerEvent, closeThis: () => void) {
  end?.();
  const { pointerId, clientX, clientY } = from;
  const listening = new AbortController();
  const options = { signal: listening.signal };
  // A finger that moves at once scrolls the row of tabs. One that rests first takes the tab, or lifts for its menu.
  let isHeld = from.pointerType !== 'touch';
  const hold = isHeld ? undefined : setTimeout(() => (isHeld = true), HOLD);
  const tab = from.target as Element;

  const follow = () => {
    const now = drag.get();
    if (!now) return;
    const layout = currentLayout();
    const target = now.drop?.target;
    const isTargetThere = target === undefined || target === 'root' || paneById(layout, target);
    if (!paneOfTab(layout, tabId) || !isTargetThere) return end?.();
    drag.set({ ...now, drop: findDrop(tabId, now.x, now.y) });
  };
  const unfollow = [workspace.subscribe(follow), area.subscribe(follow)];
  end = () => {
    listening.abort();
    clearTimeout(hold);
    for (const stop of unfollow) stop();
    end = undefined;
    document.body.classList.remove('dragging');
    drag.set(null);
  };
  const move = (event: PointerEvent) => {
    if (event.pointerId !== pointerId) return;
    if (!event.buttons) return end?.(); // It was let go where we could not see it.
    if (!isDragging()) {
      if (Math.hypot(event.clientX - clientX, event.clientY - clientY) < START_AFTER) return;
      if (!isHeld) return end?.();
      document.body.classList.add('dragging');
      setLayout(showTab(currentLayout(), tabId));
    }
    drag.set({ tabId, x: event.clientX, y: event.clientY, drop: findDrop(tabId, event.clientX, event.clientY) });
  };
  const drop = (event: PointerEvent) => {
    if (event.pointerId !== pointerId) return;
    const wasDragged = isDragging();
    const drop = drag.get()?.drop;
    end?.();
    const layout = currentLayout();
    if (!wasDragged && from.pointerType === 'touch' && isHeld) moveMenu(tabId, tab.closest<HTMLElement>('.tab')!, closeThis);
    else if (!wasDragged) setLayout(showTab(layout, tabId));
    else if (drop) setLayout(drop.edge ? splitAt(layout, drop.target, drop.edge, tabId) : moveTo(layout, drop.target, tabId, drop.index));
    focusTab();
  };
  document.addEventListener('pointermove', move, options);
  document.addEventListener('pointerup', drop, options);
  document.addEventListener('pointercancel', () => end?.(), options);
  // Or the browser takes the move for a scroll of its own, and the drag ends.
  document.addEventListener('touchmove', (event) => isHeld && event.preventDefault(), { ...options, passive: false });
}

/** Where a tab can go without dragging it. */
function moveMenu(tabId: string, anchor: HTMLElement, closeThis: () => void) {
  const layout = currentLayout();
  const from = paneOfTab(layout, tabId);
  if (!from) return;
  const other = panesOf(layout.root).find(({ id }) => id !== from.id);
  const split = (text: string, edge: Edge): MenuItem => ({
    text,
    cannot: from.tabs.length === 1 ? 'There is only one tab in this pane.' : fits(shownIn(layout, area.get()).panes.get(from.id)!, edge) ? null : 'This pane is too small to split.',
    run: () => setLayout(splitAt(currentLayout(), from.id, edge, tabId)),
  });
  openMenu(anchor, 'Move this tab', [
    ...(other ? [{ text: 'To the other pane', run: () => setLayout(moveTo(currentLayout(), other.id, tabId)) }] : [split('To the right', 'right'), split('Below', 'bottom')]),
    { text: 'Close this tab', icon: 'close', run: closeThis },
  ]);
}

function findDrop(tabId: string, clientX: number, clientY: number): Drop | null {
  const work = document.getElementById('work')!.getBoundingClientRect();
  const x = clientX - work.left;
  const y = clientY - work.top;
  const size = area.get();
  const whole = { x: 0, y: 0, ...size };
  const reaches = (rect: Rect) => x >= rect.x - 4 && x <= rect.x + rect.w + 4 && y >= rect.y - 4 && y <= rect.y + rect.h + 4;
  if (!reaches(whole)) return null;

  const layout = currentLayout();
  const { panes } = shownIn(layout, size);
  const [target, rect] = layout.zoomId ? [layout.zoomId, whole] : ([...panes].find(([, rect]) => reaches(rect)) ?? []);
  const from = paneOfTab(layout, tabId);
  if (!target || !rect || !from) return null;
  const isAlone = from.id === target && from.tabs.length === 1;

  if (y - rect.y < STRIP) return dropInRow(target, clientX, work);

  if (panes.size > 1 && !layout.zoomId) {
    const edge = x < RIM ? 'left' : x > size.w - RIM ? 'right' : y > size.h - RIM ? 'bottom' : null;
    if (edge && fitsBeside(layout, size, edge) && !(isAlone && isAlreadyThere(layout, target, edge))) return { target: 'root', edge, rect: part(whole, edge, 1 / 3) };
  }
  // A tablet has room for two panes at most.
  if (isAlone || (screen.get().kind === 'tablet' && panes.size > 1)) return target === from.id ? null : { target, rect };
  const distances: [Edge, number][] = [
    ['left', (x - rect.x) / rect.w],
    ['right', (rect.x + rect.w - x) / rect.w],
    ['top', (y - rect.y - STRIP) / (rect.h - STRIP)],
    ['bottom', (rect.y + rect.h - y) / rect.h],
  ];
  const [edge, distance] = distances.reduce((best, one) => (one[1] < best[1] ? one : best));
  if (distance < EDGE_ZONE && fits(rect, edge)) return { target, edge, rect: part(rect, edge, 1 / 2) };
  return target === from.id ? null : { target, rect };
}

/** Between which tabs the drop lands, shown as a thin line. */
function dropInRow(paneId: string, clientX: number, work: DOMRect): Drop {
  const tabs = [...document.querySelectorAll(`.pane[data-pane="${paneId}"] .tab`)].map((tab) => tab.getBoundingClientRect());
  const after = tabs.findIndex((tab) => clientX < tab.left + tab.width / 2);
  const index = after === -1 ? tabs.length : after;
  const beside = tabs[index] ?? tabs.at(-1);
  if (!beside) return { target: paneId, index, rect: { x: 0, y: 0, w: 0, h: 0 } }; // Not drawn yet.
  const x = (tabs[index] ? beside.left - 3 : beside.right + 1) - work.left;
  return { target: paneId, index, rect: { x, y: beside.top - work.top + 3, w: 3, h: beside.height - 6 } };
}

/** With two panes side by side, dropping one at its own outer edge would change nothing. */
function isAlreadyThere({ root }: Layout, paneId: string, edge: Edge) {
  if (root.type !== 'split' || panesOf(root).length !== 2) return false;
  const isAcross = edge !== 'bottom';
  return (root.dir === 'row') === isAcross && root.children[edge === 'left' ? 0 : 1]?.id === paneId;
}

function part({ x, y, w, h }: Rect, edge: Edge, share: number): Rect {
  const width = w * share - 4;
  const height = h * share - 4;
  switch (edge) {
    case 'left':
      return { x, y, w: width, h };
    case 'right':
      return { x: x + w - width, y, w: width, h };
    case 'top':
      return { x, y, w, h: height };
    case 'bottom':
      return { x, y: y + h - height, w, h: height };
  }
}

