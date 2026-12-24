import { isRecord, isTextList } from '../lib/check.ts';

// The pane layout: a tree of splits and panes, and every pane holds its own tabs. These functions
// never change a layout; they return the next one.

export type Edge = 'left' | 'right' | 'top' | 'bottom';

export interface Pane {
  type: 'pane';
  id: string;
  tabs: string[];
  active: string;
}

export interface Split {
  type: 'split';
  id: string;
  dir: 'row' | 'col';
  children: PaneNode[];
  /** The share of each child. Together they are 1. */
  sizes: number[];
}

export type PaneNode = Pane | Split;

export interface Layout {
  root: PaneNode;
  focusId: string;
  /** The pane that fills the whole area, if there is one. */
  zoomId: string | null;
  /** All panes, the one that had the focus last at the end. When there is little room, the first ones make way. */
  recent: string[];
}

export interface Size {
  w: number;
  h: number;
}

export interface Rect extends Size {
  x: number;
  y: number;
}

/** The space between two children of a split, which the user can drag. */
export interface Bar extends Rect {
  splitId: string;
  dir: 'row' | 'col';
  /** The children of the split on both sides of it. There can be hidden ones in between. */
  between: [number, number];
  /** The shares of all children as they are drawn now, which differs from what is stored when there is little room. */
  sizes: number[];
  /** How many pixels a share of 1 is. */
  whole: number;
  /** The smallest these two children can be, in pixels. */
  least: [number, number];
  /** How much of the two panes beside it the first one has, 0 to 1. */
  share: number;
}

export const GAP = 8;
/** Less than this is no use: a message box and a few lines of text. */
export const MIN_WIDTH = 260;
export const MIN_HEIGHT = 200;

const isAcross = (edge: Edge) => edge === 'left' || edge === 'right';
const dirOf = (edge: Edge) => (isAcross(edge) ? 'row' : 'col');

let lastId = 0;
/** Higher for a newer pane, also after a restart. */
function newId() {
  lastId = Math.max(Date.now(), lastId + 1);
  return String(lastId);
}

const newPane = (tabs: string[]): Pane => ({ type: 'pane', id: newId(), tabs, active: tabs[0]! });

export function singlePane(tabId: string): Layout {
  const root = newPane([tabId]);
  return { root, focusId: root.id, zoomId: null, recent: [root.id] };
}

// ---- Looking things up ----

export const panesOf = (node: PaneNode): Pane[] => (node.type === 'pane' ? [node] : node.children.flatMap(panesOf));
export const paneById = (layout: Layout, id: string) => panesOf(layout.root).find((pane) => pane.id === id);
export const paneOfTab = (layout: Layout, tabId: string) => panesOf(layout.root).find((pane) => pane.tabs.includes(tabId));
export const focusedPane = (layout: Layout) => paneById(layout, layout.focusId) ?? panesOf(layout.root)[0]!;

const splitsOf = (node: PaneNode): Split[] => (node.type === 'pane' ? [] : [node, ...node.children.flatMap(splitsOf)]);
const parentOf = (layout: Layout, id: string) =>
  splitsOf(layout.root).find((split) => split.children.some((child) => child.id === id));

const NONE: ReadonlySet<string> = new Set();

const isGone = (node: PaneNode, hidden: ReadonlySet<string>): boolean =>
  node.type === 'pane' ? hidden.has(node.id) : node.children.every((child) => isGone(child, hidden));

/** The least room a part of the layout needs. */
function smallest(node: PaneNode, dir: 'row' | 'col', hidden = NONE): number {
  if (node.type === 'pane') return dir === 'row' ? MIN_WIDTH : MIN_HEIGHT;
  const each = node.children.filter((child) => !isGone(child, hidden)).map((child) => smallest(child, dir, hidden));
  return node.dir === dir ? each.reduce((a, b) => a + b, 0) + GAP * (each.length - 1) : Math.max(...each);
}

/**
 * The panes that make way because there is no room for all of them at a useful size. The ones that
 * had the focus longest ago go first, and the focused one never does.
 */
export function hiddenIn(layout: Layout, { w, h }: Size): ReadonlySet<string> {
  const hidden = new Set<string>();
  const lacking = () => Math.max(0, smallest(layout.root, 'row', hidden) - w) + Math.max(0, smallest(layout.root, 'col', hidden) - h);
  const rest = layout.recent.filter((id) => id !== focusedPane(layout).id);
  for (let now = lacking(); now > 0 && rest.length; now = lacking()) {
    // One that is not in the way can stay, unless there is no such pane.
    const helps = rest.findIndex((id) => {
      hidden.add(id);
      const less = lacking() < now;
      hidden.delete(id);
      return less;
    });
    hidden.add(rest.splice(Math.max(0, helps), 1)[0]!);
  }
  return hidden;
}

/** Divides pixels by share, but gives nobody less than it needs, as long as there is enough. */
function divide(total: number, shares: number[], least: number[]): number[] {
  const isShort = new Set<number>();
  for (;;) {
    const left = total - [...isShort].reduce((sum, index) => sum + least[index]!, 0);
    const sum = shares.reduce((all, share, index) => (isShort.has(index) ? all : all + share), 0);
    const sizes = shares.map((share, index) => (isShort.has(index) ? least[index]! : (left * share) / sum));
    const next = sizes.findIndex((size, index) => !isShort.has(index) && size < least[index]! - 0.01);
    if (next === -1) return sizes;
    isShort.add(next);
    if (isShort.size === shares.length) {
      const all = shares.reduce((a, b) => a + b, 0);
      return shares.map((share) => (total * share) / all);
    }
  }
}

/** Where everything is. Hidden panes have no place, and the others fill the area. */
export function placesOf(root: PaneNode, { w, h }: Size, hidden = NONE): { panes: Map<string, Rect>; bars: Bar[] } {
  const panes = new Map<string, Rect>();
  const bars: Bar[] = [];
  const place = (node: PaneNode, rect: Rect) => {
    if (node.type === 'pane') {
      panes.set(node.id, rect);
      return;
    }
    const isRow = node.dir === 'row';
    const shown = node.children.map((child, index) => ({ child, index })).filter(({ child }) => !isGone(child, hidden));
    const total = (isRow ? rect.w : rect.h) - GAP * (shown.length - 1);
    const least = shown.map(({ child }) => smallest(child, node.dir, hidden));
    const pixels = divide(total, shown.map(({ index }) => node.sizes[index]!), least);
    const whole = total / shown.reduce((sum, { index }) => sum + node.sizes[index]!, 0);
    const sizes = [...node.sizes];
    shown.forEach(({ index }, at) => (sizes[index] = pixels[at]! / whole));
    let from = isRow ? rect.x : rect.y;
    shown.forEach(({ child, index }, at) => {
      const size = pixels[at]!;
      place(child, isRow ? { ...rect, x: from, w: size } : { ...rect, y: from, h: size });
      from += size;
      const next = shown[at + 1];
      if (!next) return;
      const bar = isRow ? { x: from, y: rect.y, w: GAP, h: rect.h } : { x: rect.x, y: from, w: rect.w, h: GAP };
      bars.push({
        ...bar,
        splitId: node.id,
        dir: node.dir,
        between: [index, next.index],
        sizes,
        whole,
        least: [least[at]!, least[at + 1]!],
        share: size / (size + pixels[at + 1]!),
      });
      from += GAP;
    });
  };
  if (!isGone(root, hidden)) place(root, { x: 0, y: 0, w, h });
  return { panes, bars };
}

/** What is really on screen in an area of this size, without looking at zoom. */
export const shownIn = (layout: Layout, area: Size) => placesOf(layout.root, area, hiddenIn(layout, area));

/** Whether a pane of this size can be split at this edge. */
export const fits = (size: Size, edge: Edge) =>
  isAcross(edge) ? size.w >= MIN_WIDTH * 2 + GAP : size.h >= MIN_HEIGHT * 2 + GAP;

/** Whether there is room for one more pane along an edge of the whole area. */
export const fitsBeside = ({ root }: Layout, area: Size, edge: Edge) =>
  isAcross(edge) ? area.w >= smallest(root, 'row') + GAP + MIN_WIDTH : area.h >= smallest(root, 'col') + GAP + MIN_HEIGHT;

/** The pane next to this one on that side: the nearest, then the one that lines up best. */
export function neighbour(layout: Layout, paneId: string, edge: Edge, area: Size): string | null {
  const { panes } = shownIn(layout, area);
  const from = panes.get(paneId);
  if (!from) return null;
  let best: string | null = null;
  let bestScore = Infinity;
  for (const [id, rect] of panes) {
    if (id === paneId) continue;
    const overlapX = Math.min(from.x + from.w, rect.x + rect.w) - Math.max(from.x, rect.x) > 0;
    const overlapY = Math.min(from.y + from.h, rect.y + rect.h) - Math.max(from.y, rect.y) > 0;
    const gap = {
      left: from.x - (rect.x + rect.w),
      right: rect.x - (from.x + from.w),
      top: from.y - (rect.y + rect.h),
      bottom: rect.y - (from.y + from.h),
    }[edge];
    // Places are fractions of pixels, so touching panes can overlap by a hair.
    if (gap < -0.5 || !(isAcross(edge) ? overlapY : overlapX)) continue;
    const off = isAcross(edge)
      ? Math.abs(rect.y + rect.h / 2 - (from.y + from.h / 2))
      : Math.abs(rect.x + rect.w / 2 - (from.x + from.w / 2));
    const score = gap * 10 + off;
    if (score < bestScore) {
      bestScore = score;
      best = id;
    }
  }
  return best;
}

// ---- Changing the layout ----

/** Works on a copy, then removes empty panes, unwraps single children and merges splits that run the same way. */
function change(layout: Layout, work: (copy: Layout) => void): Layout {
  const copy = structuredClone(layout);
  work(copy);
  return tidy(copy) ?? layout;
}

function tidy(layout: Layout): Layout | null {
  const walk = (node: PaneNode): PaneNode | null => {
    if (node.type === 'pane') return node.tabs.length ? node : null;
    const children: PaneNode[] = [];
    const sizes: number[] = [];
    node.children.forEach((child, index) => {
      const kept = walk(child);
      const size = node.sizes[index]!;
      if (!kept) return;
      if (kept.type === 'split' && kept.dir === node.dir) {
        children.push(...kept.children);
        sizes.push(...kept.sizes.map((inner) => inner * size));
      } else {
        children.push(kept);
        sizes.push(size);
      }
    });
    if (children.length < 2) return children[0] ?? null;
    const sum = sizes.reduce((a, b) => a + b, 0);
    return { ...node, children, sizes: sizes.map((size) => size / sum) };
  };
  const root = walk(layout.root);
  if (!root) return null;
  const panes = panesOf(root);
  const isThere = (id: string | null) => panes.some((pane) => pane.id === id);
  const known = layout.recent.filter(isThere);
  const focusId = isThere(layout.focusId) ? layout.focusId : (known.at(-1) ?? panes[0]!.id);
  const unknown = panes.map(({ id }) => id).filter((id) => !known.includes(id));
  return { root, focusId, zoomId: isThere(layout.zoomId) ? layout.zoomId : null, recent: latest([...unknown, ...known], focusId) };
}

const latest = (recent: string[], id: string) => [...recent.filter((one) => one !== id), id];

function detach(layout: Layout, tabId: string) {
  const pane = paneOfTab(layout, tabId);
  if (!pane) return;
  const index = pane.tabs.indexOf(tabId);
  pane.tabs.splice(index, 1);
  if (pane.active === tabId) pane.active = pane.tabs[Math.max(0, index - 1)] ?? '';
}

/** Gives a tab its own pane at an edge of another pane, or at the outer edge of the whole area ("root"). */
export function splitAt(layout: Layout, target: string, edge: Edge, tabId: string): Layout {
  if (target !== 'root' && !paneById(layout, target)) return layout;
  return change(layout, (copy) => {
    detach(copy, tabId);
    const fresh = newPane([tabId]);
    const dir = dirOf(edge);
    const isBefore = edge === 'left' || edge === 'top';
    const node = target === 'root' ? copy.root : paneById(copy, target)!;
    const parent = target === 'root' ? undefined : parentOf(copy, target);
    if (parent?.dir === dir) {
      const index = parent.children.indexOf(node);
      const half = parent.sizes[index]! / 2;
      parent.sizes[index] = half;
      parent.children.splice(isBefore ? index : index + 1, 0, fresh);
      parent.sizes.splice(isBefore ? index : index + 1, 0, half);
    } else {
      const own = target === 'root' && node.type === 'split' ? 1 / 3 : 1 / 2;
      const split: Split = {
        type: 'split',
        id: newId(),
        dir,
        children: isBefore ? [fresh, node] : [node, fresh],
        sizes: isBefore ? [own, 1 - own] : [1 - own, own],
      };
      if (parent) parent.children[parent.children.indexOf(node)] = split;
      else copy.root = split;
    }
    copy.zoomId = null;
    copy.focusId = fresh.id;
  });
}

/** Puts a tab in a pane, at a place in its row or at the end. The tab may be new. */
export function moveTo(layout: Layout, paneId: string, tabId: string, index?: number): Layout {
  if (!paneById(layout, paneId)) return layout;
  return change(layout, (copy) => {
    const to = paneById(copy, paneId)!;
    const before = to.tabs.indexOf(tabId);
    let at = index ?? to.tabs.length;
    if (before !== -1 && (index === undefined || index > before)) at--;
    detach(copy, tabId);
    to.tabs.splice(at, 0, tabId);
    to.active = tabId;
    copy.focusId = to.id;
    if (copy.zoomId !== to.id) copy.zoomId = null;
  });
}

/** Null when this was the last tab. */
export function closeTab(layout: Layout, tabId: string): Layout | null {
  const copy = structuredClone(layout);
  detach(copy, tabId);
  return tidy(copy);
}

/** Shows a tab and moves the focus to its pane. */
export function showTab(layout: Layout, tabId: string): Layout {
  const pane = paneOfTab(layout, tabId);
  if (!pane) return layout;
  const focused = focusPane(layout, pane.id);
  if (pane.active === tabId) return focused;
  return change(focused, (copy) => {
    paneOfTab(copy, tabId)!.active = tabId;
  });
}

/** While a pane is zoomed, the zoom goes along. */
export function focusPane(layout: Layout, paneId: string): Layout {
  if (layout.focusId === paneId && (layout.zoomId === null || layout.zoomId === paneId)) return layout;
  if (!paneById(layout, paneId)) return layout;
  return { ...layout, focusId: paneId, zoomId: layout.zoomId && paneId, recent: latest(layout.recent, paneId) };
}

export const toggleZoom = (layout: Layout, paneId: string): Layout =>
  layout.zoomId ? { ...layout, zoomId: null } : { ...focusPane(layout, paneId), zoomId: paneById(layout, paneId) ? paneId : null };

/** Shows the next (1) or previous (-1) tab of the focused pane. */
export function turnTab(layout: Layout, by: 1 | -1): Layout {
  const { tabs, active } = focusedPane(layout);
  return showTab(layout, tabs.at((tabs.indexOf(active) + by) % tabs.length)!);
}

export type Push = 'split' | 'joined' | 'small' | 'none';

/** With other tabs beside it, the shown tab gets its own pane. On its own, it joins the next pane. */
export function push(layout: Layout, edge: Edge, area: Size): { layout: Layout; result: Push } {
  const pane = focusedPane(layout);
  if (pane.tabs.length > 1) {
    const rect = shownIn(layout, area).panes.get(pane.id);
    if (!rect || !fits(rect, edge)) return { layout, result: 'small' };
    return { layout: splitAt(layout, pane.id, edge, pane.active), result: 'split' };
  }
  const to = neighbour(layout, pane.id, edge, area);
  return to ? { layout: moveTo(layout, to, pane.active), result: 'joined' } : { layout, result: 'none' };
}

/** Moves a divider by some pixels, as far as the panes beside it allow. */
export function moveBar(layout: Layout, { splitId, between: [one, two], sizes, whole, least }: Bar, delta: number): Layout {
  return change(layout, (copy) => {
    const split = splitsOf(copy.root).find(({ id }) => id === splitId);
    if (split?.children.length !== sizes.length) return;
    const pair = (sizes[one]! + sizes[two]!) * whole;
    const low = Math.min(least[0], pair / 2);
    const high = pair - Math.min(least[1], pair / 2);
    const size = Math.max(low, Math.min(high, sizes[one]! * whole + delta));
    split.sizes = sizes.with(one, size / whole).with(two, (pair - size) / whole);
  });
}

/** Moves the nearest divider that runs across this direction. Null when there is none. */
export function resizePane(layout: Layout, paneId: string, edge: Edge, area: Size, step = 40): Layout | null {
  const { bars } = shownIn(layout, area);
  let childId = paneId;
  for (let parent = parentOf(layout, paneId); parent; parent = parentOf(layout, childId)) {
    const place = parent.children.findIndex(({ id }) => id === childId);
    const own = bars.filter(({ splitId, dir }) => splitId === parent?.id && dir === dirOf(edge));
    const bar = own.find(({ between }) => between[0] === place) ?? own.find(({ between }) => between[1] === place);
    if (bar) return moveBar(layout, bar, edge === 'left' || edge === 'top' ? -step : step);
    childId = parent.id;
  }
  return null;
}

/** Makes all panes equal, or only the children of one split. */
export function even(layout: Layout, splitId?: string): Layout {
  return change(layout, (copy) => {
    for (const split of splitsOf(copy.root)) {
      if (splitId === undefined || split.id === splitId) split.sizes = split.children.map(() => 1 / split.children.length);
    }
  });
}

// ---- After a restart ----

/** Checks a saved layout. Tabs that `isKnown` refuses are left out. */
export function readLayout(saved: unknown, isKnown: (tabId: string) => boolean): Layout | null {
  const used = new Set<string>();
  const ids = new Set<string>();
  const own = (id: string) => {
    const unique = ids.has(id) ? newId() : id;
    ids.add(unique);
    return unique;
  };
  const read = (node: unknown): PaneNode | null => {
    if (!isRecord(node) || typeof node.id !== 'string') return null;
    if (node.type === 'pane') {
      if (!isTextList(node.tabs)) return null;
      const tabs = node.tabs.filter((tabId) => isKnown(tabId) && !used.has(tabId));
      for (const tabId of tabs) used.add(tabId);
      return { type: 'pane', id: own(node.id), tabs, active: tabs.find((tabId) => tabId === node.active) ?? tabs[0] ?? '' };
    }
    if (node.type !== 'split' || (node.dir !== 'row' && node.dir !== 'col') || !Array.isArray(node.children)) return null;
    const children = node.children.map(read).filter((child) => child !== null);
    const sizes = Array.isArray(node.sizes) ? node.sizes : [];
    const isUsable = sizes.length === children.length && sizes.every((size) => typeof size === 'number' && size > 0 && size < 2);
    return {
      type: 'split',
      id: own(node.id),
      dir: node.dir,
      children,
      sizes: isUsable ? (sizes as number[]) : children.map(() => 1 / children.length),
    };
  };
  if (!isRecord(saved)) return null;
  const root = read(saved.root);
  if (!root) return null;
  const { focusId, zoomId, recent } = saved;
  return tidy({
    root,
    focusId: typeof focusId === 'string' ? focusId : '',
    zoomId: typeof zoomId === 'string' ? zoomId : null,
    recent: isTextList(recent) ? [...new Set(recent)] : [],
  });
}
