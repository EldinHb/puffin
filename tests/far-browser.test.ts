import { expect, test, vi } from 'vitest';
import { FakeBrowser } from '../src/app/browser/fake.ts';
import { Viewers } from '../src/app/browser/viewers.ts';
import type { BrowserEvent, EngineMessage, FarBrowserEvent, Method, Params, PageInput, PagePicture, Reply } from '../src/protocol/index.ts';
import { ProblemError } from '../src/protocol/index.ts';
import { openerOf } from '../src/engine/remote/open-app.ts';
import { eventually, online, start, stop, TestClient } from './engine-client.ts';
import { ask, connected, pair, RemoteClient, turnOn, type Device } from './remote-client.ts';

// The browser for another device: a real engine, with the played browser as the app and real WebSockets.

const codeOf = (reply: Reply<Method>) => (reply.ok ? null : reply.problem.code);

/** The app, as far as it has the browser. */
async function openApp(client?: TestClient) {
  const app = client ?? (await online());
  const told: BrowserEvent[] = [];
  const browser = new FakeBrowser((event) => told.push(event));
  const viewers = (browser.toFar = new Viewers(browser, (picture) => picture));
  let seen = 0;
  const timer = setInterval(() => {
    for (const message of app.messages.slice(seen)) {
      seen++;
      if (message.type === 'app-ask') viewers.asked(message, (said) => app.ask('tellFar', said));
    }
  }, 2);
  await app.ask('serveBrowser', {});
  return { app, told, browser, viewers, close: () => (clearInterval(timer), viewers.over(), app.close()) };
}

class Phone extends RemoteClient {
  of<T extends FarBrowserEvent['type']>(type: T) {
    return this.messages.flatMap((one) => (one.type === 'browser' && one.event.type === type ? [one.event as Extract<FarBrowserEvent, { type: T }>] : []));
  }

  get pictures() {
    return this.messages.filter((one): one is Extract<EngineMessage, { type: 'picture' }> => one.type === 'picture');
  }

  async value<M extends Method>(method: M, params: Params<M>) {
    const reply = await this.request(method, params);
    if (!reply.ok) throw new Error(reply.problem.message);
    return reply.value;
  }

  drew = ({ pageId, number }: PagePicture) => this.value('drewPicture', { pageId, number });
  input = (pageId: string, input: PageInput) => this.value('inputPage', { pageId, input });
}

const phoneOf = async (address: string, device: Device) => (await connected(new Phone(address, device.headers))) as Phone;
const click = (x: number, y: number): PageInput => ({ type: 'click', x, y, button: 'left', count: 1, shift: false, control: false, option: false, command: false });
const text = (picture: PagePicture) => Buffer.from(picture.picture.split(',')[1]!, 'base64').toString();

async function opened(phone: Phone, word = 'garden') {
  const { value } = await phone.value('browse', { method: 'open', params: { projectId: 'p', chatId: null, address: `localhost:3000/${word}` } });
  const { page } = value as { page: { id: string } };
  await eventually(() => expect(phone.of('page').at(-1)?.page).toMatchObject({ id: page.id, isLoading: false }));
  return page.id;
}

test('a device sees a page and uses it, and gets the next picture only after it drew the last', async () => {
  const { told } = await openApp();
  const here = await online();
  const address = await turnOn(here);
  const phone = await phoneOf(address, await pair(here));
  expect(await phone.value('followBrowser', {})).toEqual({ isThere: true });
  const pageId = await opened(phone);
  expect(told.every(({ type }) => type === 'page')).toBe(true); // No tab for it on the computer.
  await phone.value('followPage', { pageId, width: 390, height: 700 });
  await eventually(() => expect(phone.pictures).toMatchObject([{ pageId, width: 390, height: 700, sizedBy: here.state.remote.devices[0]!.id }]));

  expect(codeOf(await phone.request('inputPage', { pageId, input: click(30, 370) }))).toBe('outdated'); // It is not on its screen yet.
  await phone.drew(phone.pictures[0]!);
  await phone.input(pageId, click(30, 370));
  await phone.input(pageId, { type: 'compose', text: 'ro', caret: 2 });
  await phone.input(pageId, { type: 'text', text: 'roses', replaces: 0 });
  expect(phone.of('field').map(({ field }) => field?.keyboard)).toEqual(['text']);
  expect(phone.pictures).toHaveLength(2);
  await phone.drew(phone.pictures[1]!);
  await eventually(() => expect(phone.pictures).toHaveLength(3));
  expect(text(phone.pictures[2]!)).toContain('>roses<'); // What was between is skipped.
  await phone.drew(phone.pictures[0]!); // Not the last one, so it says nothing.
  const { choices } = await phone.input(pageId, click(210, 370));
  expect(choices).toMatchObject({ kind: 'list', chosen: 0 });
  await phone.input(pageId, { type: 'choose', choicesId: choices!.id, chosen: 1 });
  expect(phone.pictures).toHaveLength(3);
  await phone.drew(phone.pictures[2]!);
  await eventually(() => expect(phone.pictures).toHaveLength(4));
  expect(await phone.value('copyInPage', { pageId })).toEqual({ text: 'roses' });
  expect((await phone.value('readPage', { pageId })).lines.find(({ name }) => name === 'Name')).toMatchObject({ value: 'roses' });
  await phone.value('leavePage', { pageId });
  expect(codeOf(await phone.request('inputPage', { pageId, input: click(1, 1) }))).toBe('invalid');
});

test('files go to a page and come from it, for the connection that asked', async () => {
  await openApp();
  const here = await online();
  const address = await turnOn(here);
  const device = await pair(here);
  const [phone, other] = [await phoneOf(address, device), await phoneOf(address, device)];
  for (const one of [phone, other]) await one.value('followBrowser', {});
  const pageId = await opened(phone, 'file');
  await phone.value('followPage', { pageId, width: 390, height: 700 });
  await eventually(() => expect(phone.pictures).toHaveLength(1));
  await phone.input(pageId, { type: 'press', number: 2 });
  await eventually(() => expect(phone.of('asks-file')).toHaveLength(1));
  const { askId } = phone.of('asks-file')[0]!;
  expect(codeOf(await phone.request('givePageFiles', { pageId, askId, fileIds: ['gone'] }))).toBe('not-found');
  const { file } = await phone.value('addFile', { file: { name: 'plan.txt', data: Buffer.from('Ferns').toString('base64') } });
  await phone.value('givePageFiles', { pageId, askId, fileIds: [file.id] });
  await eventually(() => expect(other.of('page').at(-1)?.page.title).toBe('Got a file'));

  await phone.value('browse', { method: 'go', params: { pageId, address: 'localhost:3000/download' } });
  await eventually(() => expect(phone.of('page').at(-1)?.page.title).toContain('download'));
  await phone.input(pageId, { type: 'press', number: 2 });
  await eventually(() => expect(phone.of('downloaded')).toMatchObject([{ pageId, file: { name: 'garden.txt' } }]));
  expect((await ask(address, `/files/${phone.of('downloaded')[0]!.file.id}`, { headers: device.headers })).body.toString()).toBe('Roses');
  expect([...other.of('asks-file'), ...other.of('downloaded')]).toEqual([]);
});

test('without the app it says so, and goes on by itself when that opens', async () => {
  const here = await online();
  const address = await turnOn(here);
  const phone = await phoneOf(address, await pair(here));
  expect(await phone.value('followBrowser', {})).toEqual({ isThere: false });
  expect(await phone.request('browse', { method: 'pages', params: {} })).toMatchObject({ problem: { code: 'app-closed', fix: expect.any(String) as unknown } });
  expect(codeOf(await phone.request('openApp', {}))).toBe('only-there'); // This one runs from its source.
  const first = await openApp();
  await eventually(() => expect(phone.of('app')).toEqual([{ type: 'app', isThere: true }]));
  await opened(phone);
  expect(await phone.value('openApp', {})).toEqual({}); // It is open.
  first.close();
  await eventually(() => expect(phone.of('app').at(-1)).toEqual({ type: 'app', isThere: false }));
  expect(codeOf(await phone.request('browse', { method: 'pages', params: {} }))).toBe('app-closed');
  // Its window was loaded again: the new connection can come before the old one ends.
  const [second, third] = [await openApp(), await openApp()];
  second.close();
  await eventually(() => expect(second.app.isClosed).toBe(true));
  expect(phone.of('app').at(-1)).toEqual({ type: 'app', isThere: true });
  expect(await phone.value('browse', { method: 'pages', params: {} })).toEqual({ value: { pages: [] } });
  third.close();
});

test('a question that waits ends when the app goes, and the app opens with what the engine was given', async () => {
  const open = vi.fn(() => Promise.reject(new ProblemError('command-failed', 'Puffin did not open on that computer.')));
  void stop();
  await start(0, undefined, undefined, undefined, undefined, undefined, { openApp: open });
  const silent = await online();
  await silent.ask('serveBrowser', {});
  const here = await online();
  const phone = await phoneOf(await turnOn(here), await pair(here));
  const waiting = phone.request('browse', { method: 'pages', params: {} });
  await eventually(() => expect(silent.messages.some(({ type }) => type === 'app-ask')).toBe(true));
  silent.close();
  expect(codeOf(await waiting)).toBe('app-closed');
  expect(codeOf(await phone.request('openApp', {}))).toBe('command-failed');
  expect(open).toHaveBeenCalledOnce();
});

test('a device that is removed or lost gets nothing more, and the page is not drawn any more', async () => {
  const { browser, app } = await openApp();
  const here = await online();
  const address = await turnOn(here);
  const device = await pair(here);
  const phone = await phoneOf(address, device);
  await phone.value('followBrowser', {});
  const pageId = await opened(phone);
  const draw = vi.spyOn(browser.toFar!, 'frame');
  await phone.value('followPage', { pageId, width: 390, height: 700 });
  await eventually(() => expect(phone.pictures).toHaveLength(1));
  await here.ask('removeDevice', { deviceId: device.id });
  await eventually(() => expect(phone.isClosed).toBe(true));
  await eventually(() => expect(app.messages.some((one) => one.type === 'app-ask' && one.what.type === 'left')).toBe(true));
  await new Promise((resolve) => setTimeout(resolve, 20));
  draw.mockClear();
  await browser.ask('go', { pageId, address: 'localhost:3000/other' });
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(draw).not.toHaveBeenCalled();
});

test('only a device comes in this way, and only the app answers', async () => {
  const { app } = await openApp();
  const here = await online();
  const phone = await phoneOf(await turnOn(here), await pair(here));
  const pageId = await opened((await phone.value('followBrowser', {}), phone));
  // Somebody on this computer, such as an agent that got as far as this.
  for (const [method, params] of [['browse', { method: 'pages', params: {} }], ['followBrowser', {}], ['followPage', { pageId, width: 390, height: 700 }], ['inputPage', { pageId, input: click(1, 1) }], ['readPage', { pageId }], ['copyInPage', { pageId }]] as const) expect(codeOf(await here.request(method, params)), method).toBe('invalid');
  expect(codeOf(await here.request('tellFar', { type: 'event', viewer: null, event: { type: 'closed', pageId } }))).toBe('invalid');
  expect(codeOf(await phone.request('serveBrowser', {}))).toBe('only-there');
  expect(codeOf(await phone.request('tellFar', { type: 'event', viewer: null, event: { type: 'closed', pageId } }))).toBe('only-there');
  for (const method of ['place', 'focus', 'keys']) expect(codeOf(await phone.request('browse', { method: method as 'go', params: { pageId } })), method).toBe('invalid');
  expect(codeOf(await phone.request('callPlugin', { pluginId: 'browser', name: 'did', params: {} }))).toBe('only-there');
  expect(codeOf(await phone.request('watchPlugin', { watchId: 'w', pluginId: 'browser', topic: 'work', params: {} }))).toBe('only-there');
  // What is about the window there stays there.
  await app.ask('tellFar', { type: 'event', viewer: null, event: { type: 'focused', pageId } });
  await app.ask('tellFar', { type: 'event', viewer: null, event: { type: 'closed', pageId } });
  await eventually(() => expect(phone.of('closed')).toHaveLength(1));
  expect(phone.of('focused')).toEqual([]);
  // Turned off, it is off for them too.
  await here.ask('setPlugin', { pluginId: 'browser', isOn: false });
  expect(codeOf(await phone.request('browse', { method: 'pages', params: {} }))).toBe('plugin-off');
});

test('the app is only opened when it is an app', () => {
  const program = '/Applications/Puffin.app/Contents/MacOS/Puffin';
  expect(openerOf('/Applications/Puffin.app/Contents/Resources/app.asar/out/engine/main.js', program, '/Users/x/data')).toBeTypeOf('function');
  expect(openerOf('/Users/x/puffin/out/engine/main.js', program, undefined)).toBeUndefined();
  expect(openerOf('/x/app.asar/main.js', '/usr/local/bin/node', undefined)).toBeUndefined();
});
