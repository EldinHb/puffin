import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Stage } from '../src/ui/plugins/stage.ts';

// The rest of the window is not here, only that nothing moves in it.
vi.mock('../src/ui/panes/drag.ts', () => ({ drag: still(null) }));
vi.mock('../src/ui/panes/workspace.ts', () => ({ area: still(null), moving: still(false), workspace: still(null) }));
vi.mock('../src/ui/shell/state.ts', () => ({ side: still({ isOpen: false }) }));
vi.mock('../src/ui/shell/zoom.ts', () => ({ zoom: still(1) }));
vi.mock('../src/ui/theme/theme.ts', () => ({ lookNow: still(null) }));
const still = vi.hoisted(() => (value: unknown) => ({ get: () => value, subscribe: () => () => {} }));

// What the window tells of a native view: one that has ended may never stay on the screen, however it was at that moment.

const size = { x: 10, y: 20, width: 300, height: 200 };
class Watcher {
  observe() {}
  disconnect() {}
}
/** Moves something over the view, or away. The window is not real here, so it is told by hand. */
let floats: object[] = [];
let look = () => {};

class Floating {
  constructor(readonly offsetLeft = 0, readonly offsetTop = 0, readonly offsetWidth = 900, readonly offsetHeight = 900) {}
  matches = () => false;
}

beforeEach(() => {
  vi.useFakeTimers();
  floats = [];
  vi.stubGlobal('HTMLElement', Floating);
  vi.stubGlobal('ResizeObserver', class extends Watcher {
    constructor(told: () => void) {
      super();
      look = told;
    }
  });
  vi.stubGlobal('MutationObserver', Watcher);
  vi.stubGlobal('getComputedStyle', () => ({ borderTopLeftRadius: '14px' }));
  vi.stubGlobal('document', { body: {}, getElementById: (id: string) => (id === 'over' ? { get children() { return floats; } } : null), querySelectorAll: () => [] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function begin() {
  const told: boolean[] = [];
  const element = { getBoundingClientRect: () => size, closest: () => null };
  const stage = new Stage({ place: (at) => told.push(at !== null), still: () => new Promise(() => {}) }, element as never, { decode: () => Promise.resolve() } as never);
  stage.set({ isInView: true, isThere: true, isBusy: false });
  await vi.advanceTimersByTimeAsync(200);
  expect(told).toEqual([true]);
  return { stage, told };
}
const cover = (isCovered: boolean) => {
  floats = isCovered ? [new Floating()] : [];
  look();
};

test('one that ends while it makes way for a menu is taken away, once', async () => {
  const { stage, told } = await begin();
  cover(true);
  expect(told).toEqual([true]); // It waits for its picture.
  stage.end();
  expect(told).toEqual([true, false]);
  await vi.advanceTimersByTimeAsync(5000);
  expect(told).toEqual([true, false]);
});

test('one that ends while it is shown, or long after it made way, is taken away once', async () => {
  const shown = await begin();
  shown.stage.end();
  expect(shown.told).toEqual([true, false]);

  const covered = await begin();
  cover(true);
  await vi.advanceTimersByTimeAsync(5000);
  expect(covered.told).toEqual([true, false]);
  covered.stage.end();
  expect(covered.told).toEqual([true, false]);
});

test('after a quick change to and fro it is where the last change says, and gone when it ends', async () => {
  const { stage, told } = await begin();
  for (let turn = 0; turn < 5; turn++) {
    cover(true);
    cover(false);
  }
  await vi.advanceTimersByTimeAsync(5000);
  expect(told.at(-1)).toBe(true);
  cover(true);
  cover(false);
  cover(true);
  stage.end();
  await vi.advanceTimersByTimeAsync(5000);
  expect(told.at(-1)).toBe(false);
});

test('one that has ended does not come back, whatever still tells it that something moved', async () => {
  const { stage, told } = await begin();
  cover(true);
  stage.end();
  cover(false);
  await vi.advanceTimersByTimeAsync(5000);
  expect(told).toEqual([true, false]);
});
