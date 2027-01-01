import { beforeEach, expect, test, vi } from 'vitest';
import { MOST, placeIn, textInputs } from '../src/ui/plugins/browser/far-input.ts';
import { typedSince } from '../src/ui/lib/text.ts';

// What a page from another device keeps in its browser, which all its tabs share, and what it types.

const kept = () => Object.keys(localStorage).sort();

beforeEach(() => {
  const storage = Object.create({
    getItem(name: string) {
      return (this as Record<string, string>)[name] ?? null;
    },
    setItem(name: string, value: string) {
      (this as Record<string, string>)[name] = value;
    },
    removeItem(name: string) {
      delete (this as Record<string, string>)[name];
    },
  }) as Storage;
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('window', { puffin: { afar: {} }, addEventListener: () => {} });
  vi.stubGlobal('addEventListener', () => {});
  vi.resetModules();
  storage.setItem('somebody-elses', 'theirs');
});

const page = () => import('../src/ui/lib/saved.ts');

test('a removed device takes what it kept with it, and nothing of anybody else', async () => {
  const { keepDevice, forgetRemoved, saveSoon } = await page();
  keepDevice('one');
  vi.useFakeTimers();
  saveSoon('draft', () => 'first');
  vi.runAllTimers();
  saveSoon('draft', () => 'second');
  expect(kept()).toEqual(['puffin-device', 'puffin:draft', 'somebody-elses']);
  forgetRemoved('one');
  vi.runAllTimers(); // What was still to be saved does not come back.
  vi.useRealTimers();
  expect(kept()).toEqual(['somebody-elses']);
});

test('a tab that slept through its removal leaves what a newer pairing keeps', async () => {
  const { keepDevice, forgetRemoved, saveSoon } = await page();
  keepDevice('one');
  keepDevice('two'); // Added again, in another tab.
  localStorage.setItem('puffin-proof', 'of two');
  forgetRemoved('one');
  vi.useFakeTimers();
  saveSoon('draft', () => 'of one');
  vi.runAllTimers();
  vi.useRealTimers();
  expect(kept()).toEqual(['puffin-device', 'puffin-proof', 'somebody-elses']);
});

test('what was typed since counts an emoji as the one letter that Backspace takes', () => {
  expect(typedSince('a😀', 'a')).toEqual({ replaces: 1, text: '' });
  expect(typedSince('a😀', 'a😁')).toEqual({ replaces: 1, text: '😁' });
  expect(typedSince('👩‍👩‍👧', '')).toEqual({ replaces: 1, text: '' });
  expect(typedSince('teh', 'the ')).toEqual({ replaces: 2, text: 'he ' });
  expect(typedSince('', 'é')).toEqual({ replaces: 0, text: 'é' });
});

test('without the letters of Intl, as in an older Firefox, it still counts', async () => {
  const old = Object.create(Intl) as Record<string, unknown>;
  vi.stubGlobal('Intl', new Proxy(old, { has: (at, name) => name !== 'Segmenter' && name in at }));
  const { typedSince } = await import('../src/ui/lib/text.ts');
  vi.unstubAllGlobals();
  expect(typedSince('a😀', 'a😁')).toEqual({ replaces: 1, text: '😁' });
});

test('a tab of a device that was replaced in another tab saves nothing any more', async () => {
  const { keepDevice, isStillOwn, saveSoon } = await page();
  keepDevice('one');
  expect(isStillOwn()).toBe(true);
  localStorage.setItem('puffin-device', 'two'); // Another tab.
  vi.useFakeTimers();
  saveSoon('draft', () => 'of one');
  vi.runAllTimers();
  vi.useRealTimers();
  expect(isStillOwn()).toBe(false);
  expect(kept()).toEqual(['puffin-device', 'somebody-elses']);
});

test('two tabs keep what each of them typed, and what one let go stays gone', async () => {
  const isAny = (saved: unknown) => saved as Record<string, string>;
  const open = async () => {
    vi.resetModules();
    return (await page()).sharedStore<Record<string, string>>('drafts', {}, isAny);
  };
  localStorage.setItem('puffin:drafts', JSON.stringify({ old: 'from before' }));
  const [one, two] = [await open(), await open()];
  vi.useFakeTimers();
  one.set((all) => ({ ...all, a: 'in A' }));
  vi.runAllTimers();
  two.set((all) => ({ ...all, b: 'in B' }));
  vi.runAllTimers();
  one.set({ a: 'in A, more' });
  vi.runAllTimers();
  vi.useRealTimers();
  expect(JSON.parse(localStorage.getItem('puffin:drafts')!)).toEqual({ a: 'in A, more', b: 'in B' });
});

test('lists are put together by what is in them', async () => {
  const { merged } = await page();
  expect(merged(['a', 'b'], ['b', 'c'], ['a', 'b', 'd'])).toEqual(['b', 'd', 'c']);
  expect(merged([{ id: '1', is: 1 }], [{ id: '1', is: 2 }], [{ id: '1', is: 1 }, { id: '2' }])).toEqual([{ id: '1', is: 2 }, { id: '2' }]);
  expect(merged({}, { a: 1 }, undefined)).toEqual({ a: 1 });
});

test('a tap lands where it is in the picture, whatever the shape of the page and the screen', () => {
  const box = { left: 10, top: 20, width: 360, height: 600 };
  expect(placeIn(box, { width: 1200, height: 800 }, { clientX: 190, clientY: 230 })).toMatchObject({ x: 600, y: 700 });
  expect(placeIn(box, { width: 300, height: 1200 }, { clientX: 110, clientY: 320 })).toMatchObject({ x: 200, y: 600 });
});

test('a large change goes to the page in pieces that it takes, in order', () => {
  expect(textInputs('a', 1200)).toEqual([{ type: 'text', text: '', replaces: 1000 }, { type: 'text', text: 'a', replaces: 200 }]);
  expect(textInputs('', 2000)).toEqual([{ type: 'text', text: '', replaces: 1000 }, { type: 'text', text: '', replaces: 1000 }]);
  expect(textInputs('')).toEqual([]);
  const long = `${'a'.repeat(MOST.text - 1)}😀b`;
  const all = textInputs(long, 3);
  expect(all.map(({ replaces }) => replaces)).toEqual([3, 0]);
  expect(all[1]!.text).toBe('😀b');
  expect(all.map(({ text }) => text).join('')).toBe(long);
});
