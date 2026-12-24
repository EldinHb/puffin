import { expect, test } from 'vitest';
import {
  closeTab, even, focusPane, GAP, hiddenIn, moveBar, moveTo, MIN_HEIGHT, MIN_WIDTH, neighbour, panesOf, paneOfTab, placesOf, push, readLayout, resizePane, shownIn, showTab,
  singlePane, splitAt, toggleZoom, type Edge, type Layout, type Size,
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

test('little room hides the panes that had the focus longest ago, and gives them back', () => {
  const layout = focusPane(three(), 'gone');
  const names = (area: Size) => {
    const hidden = hiddenIn(layout, area);
    return panesOf(layout.root).filter(({ id }) => !hidden.has(id)).map(({ active }) => active).join('');
  };
  expect(names(AREA)).toBe('abc');
  expect(names({ w: 400, h: 800 })).toBe('bc');
  expect(names({ w: 1200, h: 300 })).toBe('ac');
  expect(names({ w: 400, h: 300 })).toBe('c');
  expect(names({ w: 10, h: 10 })).toBe('c');
  expect(shownIn(layout, { w: 400, h: 300 }).panes.get(layout.focusId)).toEqual({ x: 0, y: 0, w: 400, h: 300 });
});

test('a small area gives each pane what it needs first, and a divider moves from where it is drawn', () => {
  const layout = moveBar(three(), placesOf(three().root, AREA).bars[0]!, 0);
  const wide = moveBar(layout, placesOf(layout.root, AREA).bars.find(({ dir }) => dir === 'row')!, 5000);
  const small = { w: 700, h: 800 };
  const at = (one: Layout) => shownIn(one, small).panes.get(pane(one, 'a').id)!.w;
  expect(at(wide)).toBeCloseTo(700 - GAP - MIN_WIDTH);
  const bar = shownIn(wide, small).bars.find(({ dir }) => dir === 'row')!;
  expect(at(moveBar(wide, bar, -50))).toBeCloseTo(700 - GAP - MIN_WIDTH - 50);
});

// Everything that can be done with panes, in any order, also with things that are gone and in areas of any size.
test.each([7, 21, 1234, 98765])('after thousands of random actions the panes are whole (seed %i)', (start) => {
  let seed = start;
  const random = (below: number) => (seed = (seed * 48271) % 2147483647) % below;
  const edges: Edge[] = ['left', 'right', 'top', 'bottom'];
  const edge = () => edges[random(4)]!;
  let made = 0;
  let open = ['t0'];
  let layout = singlePane('t0');
  let area = AREA;
  let old = layout;
  for (let step = 0; step < 4000; step++) {
    const panes = panesOf(layout.root);
    const tab = random(15) ? open[random(open.length)]! : 'gone';
    const target = random(15) ? panes[random(panes.length)]!.id : random(2) ? 'gone' : panesOf(old.root)[0]!.id;
    const isOpen = tab !== 'gone';
    switch (random(13)) {
      case 0:
        if (isOpen) layout = moveTo(layout, target, tab, random(5));
        break;
      case 1:
        if (isOpen) layout = splitAt(layout, target, edge(), tab);
        break;
      case 2:
        if (isOpen) layout = splitAt(layout, 'root', edge(), tab);
        break;
      case 3:
        layout = push(showTab(layout, tab), edge(), area).layout;
        break;
      case 4:
        layout = toggleZoom(layout, target);
        break;
      case 5:
        layout = resizePane(layout, target, edge(), area) ?? layout;
        break;
      case 6: {
        const next = closeTab(layout, tab);
        if (next) [layout, open] = [next, open.filter((one) => one !== tab)];
        break;
      }
      case 7:
      case 8: {
        const fresh = `t${++made}`;
        if (open.length < 12) [layout, open] = [moveTo(layout, layout.focusId, fresh), [...open, fresh]];
        break;
      }
      case 9:
        area = { w: random(2000), h: random(1300) };
        break;
      case 10: {
        const { bars } = shownIn(layout, area);
        if (bars.length) layout = moveBar(random(3) ? layout : even(layout), bars[random(bars.length)]!, random(800) - 400);
        break;
      }
      case 11:
        layout = readLayout(JSON.parse(JSON.stringify(layout)), () => true)!;
        break;
      default:
        layout = focusPane(layout, neighbour(layout, target, edge(), area) ?? target);
    }
    if (!random(50)) old = layout;

    const now = panesOf(layout.root);
    expect(now.flatMap((one) => one.tabs).sort()).toEqual([...open].sort());
    expect(now.every((one) => one.tabs.includes(one.active))).toBe(true);
    expect(now.some((one) => one.id === layout.focusId)).toBe(true);
    expect(layout.zoomId === null || layout.zoomId === layout.focusId).toBe(true);
    expect([...layout.recent].sort()).toEqual(now.map((one) => one.id).sort());
    expect(layout.recent.at(-1)).toBe(layout.focusId);
    const { panes: places, bars } = shownIn(layout, area);
    expect(places.has(layout.focusId)).toBe(true);
    const covered = [...places.values(), ...bars].reduce((sum, { w, h }) => sum + w * h, 0);
    expect(covered / Math.max(1, area.w * area.h)).toBeCloseTo(area.w * area.h ? 1 : 0, 4);
    if (places.size > 1) for (const { w, h } of places.values()) expect(w >= MIN_WIDTH - 0.1 && h >= MIN_HEIGHT - 0.1).toBe(true);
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
