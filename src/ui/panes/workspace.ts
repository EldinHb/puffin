import { isRecord } from '../lib/check.ts';
import { savedStore, saveSoon } from '../lib/saved.ts';
import { createStore } from '../lib/store.ts';
import {
  closeTab,
  fits,
  focusedPane,
  focusPane,
  hiddenIn,
  moveTo,
  neighbour,
  paneById,
  paneOfTab,
  panesOf,
  readLayout,
  shownIn,
  showTab,
  singlePane,
  splitAt,
  type Edge,
  type Layout,
  type Size,
} from './tree.ts';

// What is open, and where. Everything that opens, closes or moves a tab goes through here.

export interface Tab {
  /** Stays the same for as long as the tab is open, whatever happens to it. */
  id: string;
  /** A name from tabs/kinds.ts. */
  kind: string;
  /** What it shows, such as the id of a chat. Null for a chat that has not started yet. */
  about: string | null;
}

export interface Workspace {
  layout: Layout;
  /** In the order they were opened. They are drawn in this order, so that none ever moves in the page. */
  tabs: Tab[];
}

const newTab = (kind: string, about: string | null): Tab => ({ id: crypto.randomUUID(), kind, about });

function fresh(): Workspace {
  const tab = newTab('chat', null);
  return { layout: singlePane(tab.id), tabs: [tab] };
}

export const workspace = savedStore<Workspace>('workspace', fresh(), (saved) => {
  if (!isRecord(saved) || !Array.isArray(saved.tabs)) return null;
  const ids = new Set<unknown>();
  const tabs = saved.tabs
    .filter(isRecord)
    .filter((tab) => typeof tab.id === 'string' && typeof tab.kind === 'string' && !ids.has(tab.id) && ids.add(tab.id))
    .map((tab) => ({ id: tab.id, kind: tab.kind, about: typeof tab.about === 'string' ? tab.about : null }) as Tab);
  const layout = readLayout(saved.layout, (tabId) => tabs.some((tab) => tab.id === tabId));
  return layout && { layout, tabs: tabs.filter((tab) => paneOfTab(layout, tab.id)) };
});

// A first tab has a new id, and what is typed in it is kept by that id. So it is saved before anything is moved.
saveSoon('workspace', () => workspace.get());

/** The size of the working area, in pixels. */
export const area = createStore<Size>({ w: 0, h: 0 });

/**
 * While panes glide to their new places: the tabs that went to another pane. What is in them is at its
 * new place at once, because sliding there would take it across the panes in between. Null at rest.
 */
export const moving = createStore<ReadonlySet<string> | null>(null);

/** Goes up each time that something is opened or shown on request, also what was in view already. */
export const opened = createStore(0);
const showed = () => opened.set((count) => count + 1);
let movingTimer: ReturnType<typeof setTimeout> | undefined;

const shapeOf = (layout: Layout) =>
  JSON.stringify([layout.root, layout.zoomId, [...hiddenIn(layout, area.get())]], (key, value: unknown) => (key === 'tabs' || key === 'active' ? undefined : value));

/** Every tab is in one pane, and every pane has only tabs that are open. The window cannot be drawn without that. */
function isWhole({ layout, tabs }: Workspace) {
  const placed = panesOf(layout.root).flatMap((pane) => pane.tabs);
  return placed.length === tabs.length && tabs.every(({ id }) => placed.includes(id));
}

function update(next: Workspace, glide: boolean) {
  if (!isWhole(next)) {
    console.error('A change of the panes did not fit what is open, so it was left out.');
    return;
  }
  const { layout } = workspace.get();
  if (glide && shapeOf(next.layout) !== shapeOf(layout)) {
    const changed = next.tabs.filter(({ id }) => paneOfTab(next.layout, id)?.id !== paneOfTab(layout, id)?.id);
    moving.set(new Set(changed.map(({ id }) => id)));
    clearTimeout(movingTimer);
    movingTimer = setTimeout(() => moving.set(null), 700);
  }
  workspace.set(next);
}

/** Replaces the layout. Panes glide to their new places, unless the user is dragging a divider. */
export function setLayout(layout: Layout, { glide = true } = {}) {
  const now = workspace.get();
  if (layout !== now.layout) update({ ...now, layout }, glide);
}

export const currentLayout = () => workspace.get().layout;
export const activeTab = (): Tab => tabById(focusedPane(currentLayout()).active)!;
export const tabById = (id: string) => workspace.get().tabs.find((tab) => tab.id === id);
export const findTab = (kind: string, about: string | null) =>
  workspace.get().tabs.find((tab) => tab.kind === kind && tab.about === about);

/** The first one in the focused pane, or in any with `isAnywhere`. */
export const findNearby = (kind: string, isIt: (about: string) => boolean, { isAnywhere = false } = {}) => {
  const { layout, tabs } = workspace.get();
  const here = focusedPane(layout).tabs;
  return tabs.find((tab) => tab.kind === kind && tab.about !== null && (isAnywhere || here.includes(tab.id)) && isIt(tab.about));
};

/** Set where one pane at a time is shown: whether the work is in view at all. */
let onlyNow: (() => boolean) | null = null;
export const showOneAtATime = (isWork: (() => boolean) | null) => (onlyNow = isWork);

/** The tabs that are on screen, one for each pane. */
export function tabsInView(): Tab[] {
  const { layout, tabs } = workspace.get();
  if (onlyNow !== null) return onlyNow() ? tabs.filter(({ id }) => id === focusedPane(layout).active) : [];
  const shown = shownIn(layout, area.get()).panes;
  const active = panesOf(layout.root).flatMap((pane) => (shown.has(pane.id) ? [pane.active] : []));
  return tabs.filter(({ id }) => active.includes(id));
}

/** Whether it is on screen, in any pane. */
export const isInView = (kind: string, about: string | null) => tabsInView().some((tab) => tab.kind === kind && tab.about === about);

/** Whether this tab can be seen now. */
export const isTabInView = (id: string) => {
  const { layout } = workspace.get();
  if (onlyNow !== null) return onlyNow() && focusedPane(layout).active === id;
  const pane = paneOfTab(layout, id);
  return pane?.active === id && shownIn(layout, area.get()).panes.has(pane.id);
};

/** Tabs that make way as soon as something else is opened in their pane, such as an untouched new chat. */
let isBlank: (tab: Tab) => boolean = () => false;
export const setBlankTest = (test: typeof isBlank) => (isBlank = test);

interface Opening {
  /** Which open tab already has it. */
  isIt?: (tab: Tab) => boolean;
  /** Next to the focused pane, for what belongs to something in it. */
  isBeside?: boolean;
  /** In the pane of this tab, for what came from it. */
  beside?: string;
}

/** Opens something in the focused pane, or shows the tab that already has it. Nothing is ever open twice. */
export function openTab(kind: string, about: string | null, { isIt = (tab) => tab.about === about, isBeside = false, beside }: Opening = {}): Tab {
  const { layout, tabs } = workspace.get();
  const open = tabs.find((tab) => tab.kind === kind && isIt(tab));
  if (open) {
    const pane = paneOfTab(layout, open.id)!;
    const isHidden = layout.zoomId !== null && layout.zoomId !== pane.id;
    setLayout(showTab(isHidden ? { ...layout, zoomId: null } : layout, open.id));
    showed();
    return open;
  }
  const tab = newTab(kind, about);
  const from = (beside && paneOfTab(layout, beside)) || focusedPane(layout);
  const { layout: next, paneId } = isBeside ? putBeside(layout, tab.id) : { layout: moveTo(layout, from.id, tab.id), paneId: from.id };
  const pane = panesOf(layout.root).find(({ id }) => id === paneId);
  const blank = tabs.find((one) => pane?.tabs.includes(one.id) && isBlank(one));
  update({ layout: (blank && closeTab(next, blank.id)) ?? next, tabs: [...tabs.filter((one) => one !== blank), tab] }, true);
  showed();
  return tab;
}

/** In the pane to the right, or in a new one there. Without room for it, in any other pane, or else in the same one. */
function putBeside(zoomed: Layout, tabId: string): { layout: Layout; paneId: string | null } {
  const layout = { ...zoomed, zoomId: null };
  const { id } = focusedPane(layout);
  const right = neighbour(layout, id, 'right', area.get());
  const place = shownIn(layout, area.get()).panes.get(id);
  if (!right && place && fits(place, 'right')) return { layout: splitAt(layout, id, 'right', tabId), paneId: null };
  const paneId = right ?? panesOf(layout.root).find((pane) => pane.id !== id)?.id ?? id;
  return { layout: moveTo(layout, paneId, tabId), paneId };
}

/**
 * Opens something that the user did not ask for just now, next to the tab that it belongs to. What is in
 * view stays there, and so does the focus: without room for a pane of its own it goes behind another tab.
 */
export function openQuietly(kind: string, about: string, besideId: string) {
  const { layout, tabs } = workspace.get();
  const pane = paneOfTab(layout, besideId);
  if (!pane || findTab(kind, about)) return;
  const tab = newTab(kind, about);
  const place = isTabInView(besideId) && !layout.zoomId ? shownIn(layout, area.get()).panes.get(pane.id) : undefined;
  const right = place && neighbour(layout, pane.id, 'right', area.get());
  const to = (right && paneById(layout, right)) || pane;
  const isSplit = place && !right && fits(place, 'right');
  const next = isSplit ? splitAt(layout, pane.id, 'right', tab.id) : showTab(moveTo(layout, to.id, tab.id), to.active);
  update({ layout: { ...focusPane(next, layout.focusId), zoomId: layout.zoomId }, tabs: [...tabs, tab] }, true);
}

/** Brings the tab of a new chat back under its own id, behind the one in view. An untouched chat there makes way. */
export function putBack(id: string) {
  const { layout, tabs } = workspace.get();
  const pane = focusedPane(layout);
  const blank = tabs.find((one) => one.id === pane.active && isBlank(one));
  const next = moveTo(layout, pane.id, id);
  update({ layout: blank ? (closeTab(next, blank.id) ?? next) : showTab(next, pane.active), tabs: [...tabs.filter((one) => one !== blank), { id, kind: 'chat', about: null }] }, true);
}

/** Closes a tab. The working area is never empty: after the last tab a new chat opens. */
export function close(tabId: string) {
  const { layout, tabs } = workspace.get();
  const next = closeTab(layout, tabId);
  update(next ? { layout: next, tabs: tabs.filter((tab) => tab.id !== tabId) } : fresh(), true);
}

/** Changes what a tab shows. The tab itself stays, with everything the user sees in it. */
export function retarget(tabId: string, about: string) {
  const now = workspace.get();
  workspace.set({ ...now, tabs: now.tabs.map((tab) => (tab.id === tabId ? { ...tab, about } : tab)) });
}

export function focus(paneId: string) {
  setLayout(focusPane(currentLayout(), paneId));
}

export const focusedPlace = () => {
  const layout = currentLayout();
  return shownIn(layout, area.get()).panes.get(focusedPane(layout).id)!;
};

export const canSplit = (edge: Edge) => fits(focusedPlace(), edge);

/** The open tab gets its own pane. When it is alone in its pane, a new chat opens beside it. */
export function splitFocused(edge: Edge) {
  const now = workspace.get();
  const pane = focusedPane(now.layout);
  if (pane.tabs.length > 1) return setLayout(splitAt(now.layout, pane.id, edge, pane.active));
  const tab = newTab('chat', null);
  update({ layout: splitAt(now.layout, pane.id, edge, tab.id), tabs: [...now.tabs, tab] }, true);
}

export function focusNeighbour(edge: Edge) {
  const layout = currentLayout();
  const to = neighbour(layout, focusedPane(layout).id, edge, area.get());
  if (to) focus(to);
}

export const paneCount = () => panesOf(currentLayout().root).length;

/** Puts every tab in one pane. For when the panes cannot be drawn. */
export function gather() {
  const { tabs, layout } = workspace.get();
  const { active } = focusedPane(layout);
  const [first = newTab('chat', null), ...rest] = tabs;
  const pane = rest.reduce((now, tab) => moveTo(now, now.focusId, tab.id), singlePane(first.id));
  workspace.set({ layout: showTab(pane, active), tabs: [first, ...rest] });
}
