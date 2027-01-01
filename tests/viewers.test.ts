import { beforeEach, expect, test } from 'vitest';
import type { AnyBrowser } from '../src/app/browser/browser.ts';
import { isOfClipboard, modifiersOf, pressOf } from '../src/app/browser/far-keys.ts';
import { Viewers, type FarPage, type Frame, type Pixels } from '../src/app/browser/viewers.ts';
import type { AppAsk, AppSaid, PageInput, PagePicture, Problem } from '../src/protocol/index.ts';

// Who sees which picture, and when. The pages are played here: what a real one does is in app/far-browser.spec.ts.

const said: AppSaid[] = [];
const done: unknown[] = [];
let most: Pixels | null = null;
let size: (Pixels & { device: string }) | null = null;
/** On the screen of the computer it keeps its size. */
let isHere = false;
let viewers: Viewers;
let count = 0;

const page: FarPage = {
  draw: (next) => void (most = next),
  resize: (next) => {
    const isOther = !isHere && next?.width !== size?.width;
    size = next;
    return isOther;
  },
  input: (input) => (done.push(input), Promise.resolve(null)),
  copy: () => Promise.resolve('roses'),
  read: () => Promise.resolve({ lines: [], isCut: false }),
  giveFiles: () => Promise.reject(new Error('at /Users/secret')),
};

beforeEach(() => {
  said.length = done.length = count = 0;
  most = size = null;
  isHere = false;
  viewers = new Viewers({ far: () => page } as unknown as AnyBrowser, (picture, { width }) => `${picture} at ${width}`);
});

/** Gives the answer, or what went wrong. */
async function asks(viewer: string, what: AppAsk['what'], isAnswered = true): Promise<unknown> {
  const id = isAnswered ? ++count : null;
  viewers.asked({ id, viewer, device: viewer.replace(/\d/, ''), what }, (one) => (said.push(one), Promise.resolve()));
  await new Promise((resolve) => setImmediate(resolve));
  const reply = said.find((one) => one.type === 'reply' && one.id === id) as { reply: { ok: true; value: unknown } | { ok: false; problem: Problem } } | undefined;
  return reply && (reply.reply.ok ? reply.reply.value : reply.reply.problem);
}
const come = (viewer: string) => asks(viewer, { type: 'came' }, false);
const follow = (viewer: string, width: number, height = 700, scale = 1, pageId = 'p') => asks(viewer, { type: 'follow', pageId, size: { width, height, scale } });
const leave = (viewer: string) => asks(viewer, { type: 'leave', pageId: 'p' });
const picturesOf = (viewer: string): PagePicture[] => said.flatMap((one) => (one.type === 'picture' && one.viewer === viewer ? [one.picture] : []));
const drew = (viewer: string, number = picturesOf(viewer).at(-1)!.number) => asks(viewer, { type: 'drew', pageId: 'p', number }, false);
const click: PageInput = { type: 'click', x: 1, y: 1, button: 'left', count: 1, shift: false, control: false, option: false, command: false };
const put = (viewer: string, input: PageInput = click) => asks(viewer, { type: 'input', pageId: 'p', input });
/** Something changed on the page. */
const change = (picture: string) => viewers.frame('p', { picture, width: size?.width ?? 1280, height: size?.height ?? 800, sizedBy: size?.device ?? null } satisfies Frame);

test('a slow device skips pictures, never has two on the way, and always ends with the last', async () => {
  await come('phone');
  await come('tablet');
  await follow('phone', 400);
  await follow('tablet', 400);
  for (const one of ['a', 'b', 'c']) {
    change(one);
    await drew('tablet');
  }
  expect(picturesOf('tablet').map(({ picture }) => picture)).toEqual(['a', 'b', 'c']);
  expect(picturesOf('phone').map(({ picture }) => picture)).toEqual(['a']);
  await drew('phone', 999); // Of another one.
  expect(picturesOf('phone')).toHaveLength(1);
  await drew('phone');
  expect(picturesOf('phone').map(({ picture }) => picture)).toEqual(['a', 'c']);
  await drew('phone');
  await drew('phone');
  change('c'); // The same.
  expect(picturesOf('phone')).toHaveLength(2);
  change('d');
  expect(picturesOf('phone').at(-1)!.picture).toBe('d');
});

test('the page has the size of the device that touched it last, and who leaves gives it back', async () => {
  await follow('phone', 400, 700, 2);
  expect([size, most]).toEqual([{ width: 400, height: 700, device: 'phone' }, { width: 800, height: 1400 }]);
  change('a');
  await follow('tablet', 1000);
  expect(size).toMatchObject({ device: 'phone' }); // Looking changes nothing.
  expect(most).toEqual({ width: 1000, height: 1400 });
  expect(picturesOf('tablet')).toMatchObject([{ width: 400, sizedBy: 'phone' }]);
  expect(await put('tablet')).toMatchObject({ code: 'outdated' }); // It is not on its screen yet.
  await drew('tablet');
  await put('tablet', { ...click, type: 'scroll', right: 0, down: 5 } as never);
  expect(size).toMatchObject({ device: 'phone' });
  await put('tablet');
  expect(size).toEqual({ width: 1000, height: 700, device: 'tablet' });
  // Its picture is of before, so a click would land elsewhere. Text does not.
  expect(await put('tablet')).toMatchObject({ code: 'outdated' });
  expect(await put('tablet', { type: 'text', text: 'x', replaces: 0 })).toEqual({ choices: null });
  change('b');
  expect(picturesOf('tablet').at(-1)).toMatchObject({ width: 1000 });
  expect(await put('tablet')).toMatchObject({ code: 'outdated' }); // That one is on its way, and the one before is what the user sees.
  await drew('tablet');
  expect(await put('tablet')).toEqual({ choices: null });
  expect(await put('phone')).toMatchObject({ code: 'outdated' }); // It did not say yet that it drew that one.
  await drew('phone'); // The one of before. The new one is only sent now.
  expect(await put('phone')).toMatchObject({ code: 'outdated' });
  await drew('phone');
  expect(await put('phone')).toEqual({ choices: null });
  expect(size).toMatchObject({ device: 'phone' });
  await leave('phone');
  expect(size).toMatchObject({ device: 'tablet' });
  await leave('tablet');
  expect([size, most]).toEqual([null, null]);
  expect(await put('tablet')).toMatchObject({ code: 'invalid' });
});

test('a size that changes because of the computer counts at once too, and not only with its picture', async () => {
  await follow('phone', 400);
  change('a');
  await drew('phone');
  expect(await put('phone')).toEqual({ choices: null });
  viewers.resized('p');
  expect(await put('phone')).toMatchObject({ code: 'outdated' });
  expect(await put('phone', { type: 'text', text: 'x', replaces: 0 })).toEqual({ choices: null });
  isHere = true;
  size = null;
  change('a');
  expect(picturesOf('phone').at(-1)).toMatchObject({ width: 1280, sizedBy: null });
  expect(await put('phone')).toMatchObject({ code: 'outdated' });
  await drew('phone');
  expect(await put('phone')).toEqual({ choices: null });
  viewers.resized('x'); // Nobody follows that one.
});

test('a small screen gets a smaller picture when a large one looks too', async () => {
  await follow('phone', 400);
  change('a');
  await follow('tablet', 1000, 700, 2);
  await drew('phone');
  change('b');
  expect(picturesOf('phone').map(({ picture }) => picture)).toEqual(['a', 'b at 400']);
  expect(picturesOf('tablet').at(-1)!.picture).not.toContain('at');
});

test('a lost connection or engine ends it all, and a browser that is off ends the pictures', async () => {
  for (const one of ['phone', 'tablet']) await come(one);
  await follow('phone', 400);
  await follow('tablet', 1000);
  await asks('phone', { type: 'left' }, false);
  expect(size).toMatchObject({ device: 'tablet' });
  viewers.event({ type: 'closed', pageId: 'x' }, null, 'tablet');
  expect(said.filter(({ type }) => type === 'event')).toEqual([]); // Only the one that is left out is there.
  viewers.stop();
  expect([size, most]).toEqual([null, null]);
  await follow('tablet', 1000); // It is still known.
  viewers.event({ type: 'closed', pageId: 'x' }, null);
  expect(said.at(-1)).toMatchObject({ type: 'event', viewer: null });
  viewers.over();
  expect([size, most]).toEqual([null, null]);
  const before = said.length;
  change('b');
  viewers.event({ type: 'closed', pageId: 'p' }, null);
  expect(said).toHaveLength(before);
  await expect(viewers.download('p', '/x', 'tablet')).rejects.toThrow('The connection with Puffin’s engine was lost.');
});

test('one connection follows at most eight pages, and hears nothing of the inside of a fault', async () => {
  for (let at = 0; at < 8; at++) expect(await follow('phone', 400, 700, 1, `p${at}`)).toEqual({});
  expect(await follow('phone', 400)).toMatchObject({ code: 'too-many' });
  expect(await follow('phone', 500, 700, 1, 'p0')).toEqual({});
  expect(JSON.stringify(await asks('phone', { type: 'files', pageId: 'p0', askId: 'x', paths: [] }))).not.toContain('secret');
});

const key = (name: string, more = {}) => ({ type: 'key' as const, key: name, code: '', shift: false, control: false, option: false, command: false, ...more });

test('a key from afar does what the keyboard of a Mac does', () => {
  expect(pressOf(key('a', { code: 'KeyA' })).down).toMatchObject({ type: 'keyDown', text: 'a', windowsVirtualKeyCode: 65, commands: [] });
  expect(pressOf(key('Enter')).down).toMatchObject({ type: 'keyDown', text: '\r', windowsVirtualKeyCode: 13 });
  expect(pressOf(key('é')).down).toMatchObject({ type: 'keyDown', text: 'é' });
  expect(pressOf(key('ArrowLeft')).down).toMatchObject({ type: 'rawKeyDown', windowsVirtualKeyCode: 37 });
  expect(pressOf(key('F5')).down).toMatchObject({ type: 'rawKeyDown', windowsVirtualKeyCode: 116 });
  expect(pressOf(key('a', { command: true })).down).toMatchObject({ type: 'rawKeyDown', commands: ['selectAll'] });
  expect(pressOf(key('Z', { command: true, shift: true })).down).toMatchObject({ commands: ['redo'], modifiers: 12 });
  expect(pressOf(key('ArrowRight', { option: true, shift: true })).down).toMatchObject({ commands: ['moveWordRightAndModifySelection'] });
  expect(pressOf(key('Backspace', { command: true })).down).toMatchObject({ commands: ['deleteToBeginningOfLine'] });
  expect(modifiersOf(key('a', { control: true, option: true }))).toBe(3);
  expect(['c', 'X', 'v', 'b'].map((name) => isOfClipboard(key(name, { command: true })))).toEqual([true, true, true, false]);
  expect(isOfClipboard(key('c'))).toBe(false);
});
