import { expect, test } from 'vitest';
import {
  closeTab, even, focusPane, GAP, moveBar, moveTo, MIN_WIDTH, neighbour, panesOf, paneOfTab, placesOf, push, readLayout, resizePane, showTab,
  singlePane, splitAt, toggleZoom, type Edge, type Layout,
} from '../../src/ui/panes/tree.ts';

const AREA = { w: 1200, h: 800 };
const pane = (layout: Layout, tab: string) => paneOfTab(layout, tab)!;
const place = (layout: Layout, tab: string) => placesOf(layout.root, AREA).panes.get(pane(layout, tab).id)!;

/** a | (b over c) */
function three() {
  const two = splitAt(moveTo(singlePane('a'), 'x', 'a'), 'root', 'right', 'b');
  return splitAt(two, pane(two, 'b').id, 'bottom', 'c');
}

test('splits nest, and every pane gets its place', () => {
  const layout = three();
  expect(place(layout, 'a')).toEqual({ x: 0, y: 0, w: 596, h: 800 });
  expect(place(layout, 'b')).toEqual({ x: 604, y: 0, w: 596, h: 396 });
  expect(place(layout, 'c')).toEqual({ x: 604, y: 404, w: 596, h: 396 });
  expect(layout.focusId).toBe(pane(layout, 'c').id);
});

test('a split in the same direction joins the split around it', () => {
  const two = splitAt(singlePane('a'), 'root', 'right', 'b');
  const row = splitAt(two, pane(two, 'b').id, 'right', 'c');
  expect(row.root.type === 'split' && row.root.children).toHaveLength(3);
});

test('an empty pane goes, and what is beside it takes the space', () => {
  const layout = closeTab(three(), 'b')!;
  expect(panesOf(layout.root)).toHaveLength(2);
  expect(place(layout, 'c').h).toBe(800);
  expect(closeTab(singlePane('a'), 'a')).toBeNull();
});

test('neighbours are found by where panes lie', () => {
  const layout = three();
  const [a, b, c] = ['a', 'b', 'c'].map((tab) => pane(layout, tab).id) as [string, string, string];
  expect(neighbour(layout, c, 'left', AREA)).toBe(a);
  expect(neighbour(layout, c, 'top', AREA)).toBe(b);
  expect(neighbour(layout, a, 'left', AREA)).toBeNull();
});

test('pushing a tab: first its own pane, then into the next one', () => {
  const start = moveTo(singlePane('a'), '', 'a');
  const both = moveTo(start, pane(start, 'a').id, 'b');
  const split = push(both, 'right', AREA);
  expect(split.result).toBe('split');
  expect(place(split.layout, 'b').x).toBeGreaterThan(0);
  const joined = push(split.layout, 'left', AREA);
  expect(joined.result).toBe('joined');
  expect(pane(joined.layout, 'a').tabs).toEqual(['a', 'b']);
  expect(push(both, 'right', { w: 400, h: 800 }).result).toBe('small');
  expect(push(singlePane('a'), 'right', AREA).result).toBe('none');
});

test('moving a tab within its row lands where the line was', () => {
  let layout = singlePane('a');
  for (const tab of ['b', 'c']) layout = moveTo(layout, layout.focusId, tab);
  const order = (index: number, tab: string) => pane(moveTo(layout, layout.focusId, tab, index), tab).tabs.join('');
  expect(order(0, 'c')).toBe('cab');
  expect(order(3, 'a')).toBe('bca');
  expect(order(1, 'a')).toBe('abc');
  expect(order(2, 'a')).toBe('bac');
});

test('dividers stop at the smallest pane', () => {
  const layout = three();
  const bar = placesOf(layout.root, AREA).bars.find(({ dir }) => dir === 'row')!;
  expect(place(moveBar(layout, bar, -5000), 'a').w).toBeCloseTo(MIN_WIDTH);
  expect(place(moveBar(layout, bar, 5000), 'b').w).toBeCloseTo(MIN_WIDTH);
  expect(place(resizePane(layout, pane(layout, 'c').id, 'left', AREA)!, 'a').w).toBeCloseTo(556);
  expect(place(even(moveBar(layout, bar, -200)), 'a').w).toBeCloseTo(596);
  expect(resizePane(singlePane('a'), 'x', 'left', AREA)).toBeNull();
});

test('zoom follows the focus and ends with a split', () => {
  const layout = three();
  const zoomed = toggleZoom(layout, pane(layout, 'a').id);
  expect(focusPane(zoomed, pane(layout, 'b').id).zoomId).toBe(pane(layout, 'b').id);
  expect(splitAt(zoomed, pane(layout, 'a').id, 'left', 'd').zoomId).toBeNull();
  expect(toggleZoom(zoomed, 'any').zoomId).toBeNull();
});

test('after thousands of random moves every tab is there once, and the panes fill the area', () => {
  let seed = 7;
  const random = (below: number) => (seed = (seed * 48271) % 2147483647) % below;
  const edges: Edge[] = ['left', 'right', 'top', 'bottom'];
  const tabs = ['a', 'b', 'c', 'd', 'e', 'f'];
  let layout = tabs.slice(1).reduce((now, tab) => moveTo(now, now.focusId, tab), singlePane('a'));
  for (let step = 0; step < 3000; step++) {
    const tab = tabs[random(6)]!;
    const panes = panesOf(layout.root);
    const target = panes[random(panes.length)]!;
    const isAlone = target.tabs.length === 1 && target.tabs[0] === tab;
    const kind = random(6);
    if (kind === 0) layout = moveTo(layout, target.id, tab, random(target.tabs.length + 1));
    else if (kind === 1 && !isAlone) layout = splitAt(layout, target.id, edges[random(4)]!, tab);
    else if (kind === 2 && panes.length > 1) layout = splitAt(layout, 'root', edges[random(4)]!, tab);
    else if (kind === 3) layout = push(showTab(layout, tab), edges[random(4)]!, AREA).layout;
    else if (kind === 4) layout = toggleZoom(layout, target.id);
    else layout = resizePane(layout, target.id, edges[random(4)]!, AREA) ?? layout;

    const now = panesOf(layout.root);
    expect(now.flatMap((one) => one.tabs).sort()).toEqual(tabs);
    expect(now.every((one) => one.tabs.includes(one.active))).toBe(true);
    expect(now.some((one) => one.id === layout.focusId)).toBe(true);
    const { panes: places, bars } = placesOf(layout.root, AREA);
    const covered = [...places.values(), ...bars].reduce((sum, { w, h }) => sum + w * h, 0);
    expect(covered).toBeCloseTo(AREA.w * AREA.h, 0);
  }
});

test('a saved layout comes back, without what is unknown or broken', () => {
  const layout = three();
  const saved = JSON.parse(JSON.stringify(layout)) as unknown;
  expect(readLayout(saved, () => true)).toEqual(layout);
  const without = readLayout(saved, (tab) => tab !== 'b')!;
  expect(panesOf(without.root).map((one) => one.active)).toEqual(['a', 'c']);
  expect(readLayout(saved, () => false)).toBeNull();
  for (const broken of [null, 1, {}, { root: {} }, { root: { type: 'split', id: 'x' } }]) expect(readLayout(broken, () => true)).toBeNull();
  expect(GAP).toBe(8);
});
