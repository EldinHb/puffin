import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { FarPanels } from '../src/engine/remote/panels.ts';
import type { Window } from '../src/engine/server.ts';
import { CALL_BURST, CALLS_A_SECOND, MOST_ASKED, MOST_CALLS, MOST_FOLLOWED, ProblemError, type From } from '../src/protocol/index.ts';

// The record that the engine keeps of panels on other devices, without an engine: its limits, what ends them, and what goes
// into a page. Through the door and the engine it is in remote-panels.test.ts.

let now = 0;
let isOn: boolean;
let files: Map<string, Buffer>;
let closed: string[];
let reads: number;
let panels: FarPanels;

beforeEach(() => {
  now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  isOn = true;
  closed = [];
  reads = 0;
  files = new Map([['panel.html', Buffer.from('<p>Hello</p>')], ['app.js', Buffer.from('1')]]);
  panels = new FarPanels({
    allowed: () => {
      if (!isOn) throw new ProblemError('plugin-off', 'It is turned off.');
      return () => (reads++, Promise.resolve(files));
    },
    kit: (path) => (path === 'puffin/far.js' ? Buffer.from('// far') : undefined),
    closed: (panelId) => closed.push(panelId),
  });
});
afterEach(() => {
  vi.restoreAllMocks();
});

function connection(deviceId = 'phone') {
  const endings: (() => void)[] = [];
  const window: Window = { send: () => {}, watches: new Map(), afar: { isPage: true, deviceId }, onClosed: (then) => void endings.push(then) };
  return { window, end: () => endings.splice(0).forEach((one) => one()) };
}
const what = { pluginId: 'guest', hash: 'h', file: 'panel.html', projectId: 'p', chatId: null };
const open = (window: Window) => panels.open(window, what);
const tokenOf = (path: string) => path.split('/')[2]!;
const codeOf = (work: Promise<unknown>) => work.then(() => 'ok', (error: unknown) => (error as ProblemError).problem.code);
/** A question, and what lets it be answered. */
function asks(window: Window, panelId: string, question: unknown[] = []) {
  const answer = Promise.withResolvers<void>();
  return { answer: () => answer.resolve(), done: codeOf(panels.call(window, panelId, question, () => answer.promise)) };
}
const ask = (window: Window, panelId: string, question: unknown[] = []) => codeOf(panels.call(window, panelId, question, () => Promise.resolve()));
/** As `Plugins` does it: it is in `watches` until it ends. */
const follow = (window: Window, panelId: string, watchId: string, ended: string[] = []) =>
  panels.watch(window, panelId, watchId, [], () => {
    window.watches.set(watchId, () => (window.watches.delete(watchId), void ended.push(watchId)));
    return Promise.resolve();
  });

test('the engine says who asks, and only for the connection that opened the panel', async () => {
  const mine = connection();
  const other = connection('phone'); // The same device, in another tab.
  const { panelId } = await open(mine.window);
  const who: From[] = [];
  await panels.call(mine.window, panelId, [], (from) => Promise.resolve(who.push(from)));
  expect(who).toEqual([{ pluginId: 'guest', hash: 'h', projectId: 'p', chatId: null }]);
  expect(await ask(other.window, panelId)).toBe('not-found');
  expect(await ask(mine.window, 'no-such-panel')).toBe('not-found');
  panels.close(other.window, panelId); // It cannot close it either.
  expect(closed).toEqual([]);
  expect(await ask(mine.window, panelId)).toBe('ok');
  expect(await codeOf(panels.open({ ...mine.window, afar: null }, what))).toBe('invalid');
});

test('its files come by their exact names, and go with it', async () => {
  const { window } = connection();
  const one = await open(window);
  const token = tokenOf(one.path);
  expect(one.path).toBe(`/panel/${token}/panel.html`);
  expect(token).toMatch(/^[\w-]{43}$/);
  expect(panels.file(token, 'app.js')).toMatchObject({ type: 'text/javascript; charset=utf-8', deviceId: 'phone' });
  expect(panels.file(token, 'puffin/far.js')?.body.toString()).toBe('// far');
  for (const path of ['App.js', 'PANEL.HTML', '../app.js', './app.js', '/app.js', 'x/../app.js', 'puffin/kit.js', '__proto__', '']) expect([path, panels.file(token, path)]).toEqual([path, null]);
  const two = await open(window);
  expect(tokenOf(two.path)).not.toBe(token);
  expect(reads).toBe(1); // Panels of one version share what was read.
  panels.close(window, one.panelId);
  expect(panels.file(token, 'app.js')).toBeNull();
  expect(panels.file(tokenOf(two.path), 'app.js')).not.toBeNull();
  expect(closed).toEqual([one.panelId]);
  panels.close(window, one.panelId); // One that is gone is no error.
  panels.close(window, two.panelId);
  await open(window);
  expect(reads).toBe(2); // With the last one it was dropped.
});

test('only a page of the plugin can be opened', async () => {
  const { window } = connection();
  for (const file of ['app.js', 'missing.html', '../panel.html', 'Panel.html', 'puffin/far.js']) expect([file, await codeOf(panels.open(window, { ...what, file }))]).toEqual([file, 'not-found']);
});

test('a panel that did not open keeps nothing in memory, and those of one version still share what was read', async () => {
  const mine = connection();
  const missing = () => codeOf(panels.open(mine.window, { ...what, file: 'missing.html' }));
  expect([await missing(), await missing(), reads]).toEqual(['not-found', 'not-found', 2]);
  // Nor one whose connection ends, or whose plugin is turned off, while its files are read.
  const other = connection('tablet');
  const ending = codeOf(open(other.window));
  other.end();
  expect(await ending).toBe('not-found');
  const turnedOff = codeOf(open(mine.window));
  isOn = false;
  expect(await turnedOff).toBe('plugin-off');
  isOn = true;
  expect(reads).toBe(4);
  // One fails while another is on its way: what was read stays for that one, and for those after it.
  const [failed, opened] = await Promise.all([missing(), open(mine.window)]);
  expect([failed, reads]).toEqual(['not-found', 5]);
  const second = await open(mine.window);
  expect(reads).toBe(5);
  panels.close(mine.window, opened.panelId);
  panels.close(mine.window, second.panelId);
  await open(mine.window);
  expect(reads).toBe(6);
});

describe('our script comes before everything of the plugin', () => {
  const src = (token: string) => `<script src="/panel/${token}/puffin/far.js"></script>`;
  const page = async (html: string) => {
    files = new Map([['panel.html', Buffer.from(html)]]);
    const { window } = connection();
    const { path } = await open(window);
    const token = tokenOf(path);
    return { token, body: panels.file(token, 'panel.html')!.body.toString() };
  };

  test.each([
    ['<!doctype html><html><head></head></html>'],
    ['\uFEFF  <!-- a --> <!-- b -->\n<!DOCTYPE HTML>\n<p>'],
  ])('with a doctype of its own for %j', async (html) => {
    const { token, body } = await page(html);
    expect(body).toBe(`<!doctype html>${src(token)}${html.replace(/^\uFEFF/, '')}`);
  });

  test.each([
    ['<p>no doctype, so as on the computer itself</p>'],
    ['<!--><script>evil()</script>--><!doctype html>'], // A browser ends that comment at once.
    ['<script>evil()</script><!doctype html>'],
  ])('and first of all in %j', async (html) => {
    const { token, body } = await page(html);
    expect(body.replace(/^<!doctype html>/, '')).toBe(src(token) + html);
  });

  test('also with many comments, at once', async () => {
    const began = Date.now();
    await page('<!--x-->'.repeat(5000) + '<p>');
    expect(Date.now() - began).toBeLessThan(2000);
  });
});

test('what is turned off or changed ends its panels, and what they followed', async () => {
  const { window } = connection();
  const { panelId, path } = await open(window);
  const ended: string[] = [];
  await follow(window, panelId, 'w1', ended);
  panels.check();
  expect(closed).toEqual([]);
  isOn = false;
  expect(panels.file(tokenOf(path), 'app.js')).toBeNull(); // Also before anybody looked.
  expect(await ask(window, panelId)).toBe('plugin-off');
  panels.check();
  expect(closed).toEqual([panelId]);
  expect(ended).toEqual(['w1']);
  isOn = true;
  expect(await ask(window, panelId)).toBe('not-found'); // It does not come back.
});

test('the end of a connection ends its panels, also of one that was still opening', async () => {
  const mine = connection();
  const other = connection('tablet');
  const one = await open(mine.window);
  const two = await open(other.window);
  const opening = codeOf(open(mine.window));
  mine.end();
  expect(await opening).toBe('not-found');
  expect(closed).toEqual([one.panelId]);
  expect(panels.file(tokenOf(one.path), 'app.js')).toBeNull();
  expect(panels.file(tokenOf(two.path), 'app.js')).not.toBeNull();
});

test('a connection has 30 panels at most, also when they are opened at once', async () => {
  const { window } = connection();
  const codes = await Promise.all(Array.from({ length: 32 }, () => codeOf(open(window))));
  expect(codes.filter((code) => code === 'ok')).toHaveLength(30);
  expect(codes.filter((code) => code === 'busy')).toHaveLength(2);
  expect(await codeOf(open(connection('tablet').window))).toBe('ok');
});

test('a panel has as many questions at once, and as large, as on the computer itself', async () => {
  const { window } = connection();
  const { panelId } = await open(window);
  const waiting = Array.from({ length: MOST_CALLS }, () => asks(window, panelId));
  expect(await ask(window, panelId)).toBe('busy');
  waiting.forEach((one) => one.answer());
  expect(new Set(await Promise.all(waiting.map(({ done }) => done)))).toEqual(new Set(['ok']));
  expect(await ask(window, panelId, ['x'.repeat(MOST_ASKED)])).toBe('invalid');
  expect(await ask(window, panelId, ['x'.repeat(MOST_ASKED - 10)])).toBe('ok');
});

test('a panel has a budget of questions that fills up again', async () => {
  const { window } = connection();
  const { panelId } = await open(window);
  for (let count = 0; count < CALL_BURST; count++) expect(await ask(window, panelId)).toBe('ok');
  expect(await ask(window, panelId)).toBe('busy');
  now += 1000;
  for (let count = 0; count < CALLS_A_SECOND; count++) expect(await ask(window, panelId)).toBe('ok');
  expect(await ask(window, panelId)).toBe('busy');
});

test('a panel follows as many topics as on the computer itself, and no id twice', async () => {
  const { window } = connection();
  const { panelId } = await open(window);
  for (let count = 0; count < MOST_FOLLOWED; count++) await follow(window, panelId, `w${count}`);
  expect(await codeOf(follow(window, panelId, 'more'))).toBe('busy');
  window.watches.get('w0')!(); // As with `unwatchPlugin`.
  expect(await codeOf(follow(window, panelId, 'more'))).toBe('ok');
  window.watches.get('w1')!();
  expect(await codeOf(follow(window, panelId, 'w2'))).toBe('invalid');
  // One that does not start takes no room.
  expect(await codeOf(panels.watch(window, panelId, 'w1', [], () => Promise.reject(new ProblemError('no-access', 'No.'))))).toBe('no-access');
  expect(await codeOf(follow(window, panelId, 'w1'))).toBe('ok');
});

test('what started while its panel was closed ends right away', async () => {
  const { window } = connection();
  const { panelId } = await open(window);
  const started = Promise.withResolvers<void>();
  const ended: string[] = [];
  const watching = panels.watch(window, panelId, 'w', [], async () => {
    await started.promise;
    window.watches.set('w', () => (window.watches.delete('w'), void ended.push('w')));
  });
  panels.close(window, panelId);
  started.resolve();
  await watching;
  expect(ended).toEqual(['w']);
});
