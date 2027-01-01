import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { FakeAgent } from '../src/engine/agents/fake.ts';
import { PluginChoices } from '../src/engine/plugin-choices.ts';
import { Store } from '../src/engine/store.ts';
import { fakeFetch } from '../src/plugins/fake-outside.ts';
import { fakePlugins } from '../src/plugins/fakes.ts';
import { Manifest, type Method, type Params, type Reply, type Result } from '../src/protocol/index.ts';
import { eventually, folder, online, openTrusted, start, stop, TestClient } from './engine-client.ts';
import { ask, connected, pair, RemoteClient, turnOn, type Device } from './remote-client.ts';

// Panels of a plugin on another device, through the engine and its door: who may have one, what it may ask, and how its
// files are given. The limits and the script in a page are in far-panels.test.ts.

let here: TestClient;
let address: string;
let projectId: string;
let device: Device;
let phone: RemoteClient;
let source: string;

const KIT: Record<string, string> = { 'puffin/far.js': '// far', 'puffin/kit.css': 'body {}' };

beforeEach(async () => {
  stop();
  await start(0, undefined, undefined, undefined, fakePlugins(0), fakeFetch(0), { agents: [new FakeAgent(0)], kit: (path) => (Object.hasOwn(KIT, path) ? Buffer.from(KIT[path]!) : undefined) });
  mkdirSync(join(folder, 'web'));
  writeFileSync(join(folder, 'web', 'index.html'), '<p>Puffin</p>');
  here = await online();
  projectId = await openTrusted(here, folder);
  source = mkdtempSync(join(tmpdir(), 'puffin-afar-'));
  await eventually(() => expect(here.state.agents).toHaveLength(1));
  address = await turnOn(here);
  device = await pair(here);
  phone = await connected(new RemoteClient(address, device.headers));
});
afterEach(() => rmSync(source, { recursive: true, force: true }));

const MANIFEST = { id: 'guest', name: 'Guest', description: 'Looks at chats.', version: '1', api: 1, needs: '1.4', permissions: ['chats:status', 'chats:draft', 'notify', 'agents:ask'] };
const PAGE = '<!doctype html><link rel="stylesheet" href="puffin/kit.css"><script type="module" src="app.js"></script><p>Hello</p>';

async function install(change: object = {}) {
  const manifest = { ...MANIFEST, ...change };
  writeFileSync(join(source, 'plugin.json'), JSON.stringify(manifest));
  writeFileSync(join(source, 'panel.html'), PAGE);
  writeFileSync(join(source, 'app.js'), 'export {};');
  writeFileSync(join(source, 'drawing.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  await here.ask('installPlugin', { proposalId: (await here.ask('lookAtPlugin', { from: source })).proposal.id });
}
const guest = () => here.state.plugins.find(({ id }) => id === 'guest')!.outside!;
const switchOn = (isDrawnAfar = true) => here.ask('setPluginAfar', { pluginId: 'guest', hash: guest().hash, isDrawnAfar });
const what = () => ({ pluginId: 'guest', hash: guest().hash, file: 'panel.html', projectId, chatId: null });

const codeOf = (reply: Reply<Method>) => (reply.ok ? 'ok' : reply.problem.code);
const refusal = async <M extends Method>(method: M, params: Params<M>, by: RemoteClient | TestClient = phone) => codeOf(await by.request(method, params));
async function open(by = phone): Promise<Result<'openFarPanel'>> {
  const reply = await by.request('openFarPanel', what());
  if (!reply.ok) throw new Error(reply.problem.message);
  return reply.value;
}
const call = (panelId: string, name: string, params: unknown = {}, more: object = {}, by = phone) => by.request('callPlugin', { pluginId: 'puffin', name, params, panelId, ...more });
const folderOf = (path: string) => path.slice(0, path.lastIndexOf('/') + 1);

/** What a frame loads: no cookie, no origin of its own, and from another site as a browser sees it. */
const load = (path: string, headers: Record<string, string> = {}, method = 'GET') => ask(address, path, { method, headers: { origin: 'null', 'sec-fetch-site': 'cross-site', ...headers } });
/** Where our page sends the frame: with the cookie. */
const visit = (path: string, by = device) => ask(address, path, { headers: { cookie: by.headers.cookie!, 'sec-fetch-site': 'same-origin', 'sec-fetch-dest': 'iframe', 'sec-fetch-mode': 'navigate' } });

test('no panel without the switch of the user, for exactly the version in use, and only from afar', async () => {
  await install();
  expect(guest().isDrawnAfar).toBe(false);
  expect(await refusal('openFarPanel', what())).toBe('no-access');
  expect(await refusal('setPluginAfar', { pluginId: 'guest', hash: 'f'.repeat(64), isDrawnAfar: true })).toBe('too-late');
  expect(await refusal('setPluginAfar', { pluginId: 'files', hash: 'x', isDrawnAfar: true })).toBe('invalid');
  expect(guest().isDrawnAfar).toBe(false);

  // A paired device may switch it on, as the window can.
  expect(await refusal('setPluginAfar', { pluginId: 'guest', hash: guest().hash, isDrawnAfar: true })).toBe('ok');
  await eventually(() => expect(guest().isDrawnAfar).toBe(true));
  expect(await refusal('openFarPanel', what())).toBe('ok');
  expect(await refusal('openFarPanel', what(), here)).toBe('invalid'); // On this computer the app draws them.
  expect(await refusal('openFarPanel', { ...what(), hash: 'f'.repeat(64) })).toBe('plugin-off');
  expect(await refusal('openFarPanel', { ...what(), pluginId: 'files' })).toBe('plugin-off');
  expect(await refusal('openFarPanel', { ...what(), file: '../panel.html' })).toBe('not-found');
  await here.ask('setPlugin', { pluginId: 'guest', isOn: false });
  expect(await refusal('openFarPanel', what())).toBe('plugin-off');
});

test('its page comes with the cookie, and what it loads with the token alone', async () => {
  await install();
  await switchOn();
  const { path } = await open();
  expect(path).toMatch(/^\/panel\/[\w-]{43}\/panel\.html$/);
  const own = folderOf(path);

  const page = await visit(path);
  expect(page.status).toBe(200);
  expect(page.body.toString()).toBe(`<!doctype html><script src="${own}puffin/far.js"></script>${PAGE}`);
  expect(page.headers['content-type']).toBe('text/html; charset=utf-8');
  expect(page.headers['x-content-type-options']).toBe('nosniff');
  expect(page.headers['cache-control']).toBe('no-store');
  expect(page.headers['referrer-policy']).toBe('no-referrer');
  expect(page.headers['x-frame-options']).toBeUndefined();
  const policy = page.headers['content-security-policy'] as string;
  const folder = `${address}${own}`;
  expect(policy.split('; ')).toEqual([
    'sandbox allow-scripts allow-forms', "default-src 'none'", `script-src ${folder}`, `style-src ${folder} 'unsafe-inline'`, `img-src ${folder} data: blob:`, `font-src ${folder} data:`,
    `media-src ${folder} data: blob:`, "connect-src 'none'", "frame-src 'none'", "worker-src 'none'", "form-action 'none'", "base-uri 'none'", "webrtc 'block'", `frame-ancestors ${address}`,
  ]);

  // A page of it, without the cookie or with that of another device.
  expect((await load(path)).status).toBe(401);
  expect((await visit(path, await pair(here))).status).toBe(401);

  const script = await load(`${own}app.js`);
  expect(script).toMatchObject({ status: 200, headers: { 'content-type': 'text/javascript; charset=utf-8', 'access-control-allow-origin': '*', 'cross-origin-resource-policy': 'cross-origin' } });
  expect(script.body.toString()).toBe('export {};');
  expect((await load(`${own}puffin/far.js`)).body.toString()).toBe('// far');
  expect((await load(`${own}puffin/kit.css`)).body.toString()).toBe('body {}');
  // Nothing but an .html file can run anything, also when the frame is sent to it.
  expect((await load(`${own}drawing.svg`)).headers['content-security-policy']).toBe(`default-src 'none'; style-src 'unsafe-inline'; sandbox; frame-ancestors ${address}`);

  const head = await load(`${own}app.js`, {}, 'HEAD');
  expect([head.status, head.body.length, head.headers['content-length']]).toEqual([200, 0, '10']);
  const part = await load(`${own}app.js`, { range: 'bytes=0-5' });
  expect([part.status, part.body.toString(), part.headers['content-range']]).toEqual([206, 'export', 'bytes 0-5/10']);

  for (const name of ['App.js', 'APP.JS', '../app.js', '%2e%2e/app.js', '..%2fapp.js', 'x/../app.js', './app.js', '%', 'missing.js', 'puffin/kit.js', '']) {
    expect([name, (await load(`${own}${name}`)).status]).toEqual([name, 404]);
  }
  expect((await load(`/panel/${'a'.repeat(43)}/app.js`)).status).toBe(404);
  expect((await load(`${own.toUpperCase()}app.js`)).status).not.toBe(200);
  expect((await load('/panel/app.js')).status).toBe(404);
  expect((await load(`${own}app.js`, {}, 'POST')).status).toBe(405);
  expect((await load(`${own}app.js`, { host: 'elsewhere.example' })).status).toBe(421);
  expect((await load(`${own}app.js`, { origin: 'https://elsewhere.example' })).status).toBe(403);
  expect((await load(`${own}app.js`, { 'tailscale-funnel-request': '?1' })).status).toBe(403);
});

test('all else of the door keeps its strict headers, and only our page may frame panels', async () => {
  const page = await ask(address, '/');
  expect(page.headers['x-frame-options']).toBe('DENY');
  expect(page.headers['access-control-allow-origin']).toBeUndefined();
  expect(page.headers['content-security-policy']).toContain(`frame-src ${address}/panel/; `);
  expect(page.headers['content-security-policy']).toContain("frame-ancestors 'none'");
  const me = await ask(address, '/me', { headers: device.headers });
  expect(me.headers).toMatchObject({ 'x-frame-options': 'DENY', 'content-security-policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'" });
  expect((await ask(address, '/me', { headers: { ...device.headers, origin: 'null' } })).status).toBe(403);
});

test('a panel ends with its close, its switch, its version, its plugin, its connection and its device', async () => {
  await install();
  await switchOn();
  const statusOf = async (path: string) => (await load(`${folderOf(path)}app.js`)).status;
  const isGone = async ({ panelId, path }: Result<'openFarPanel'>, by = phone) => {
    await eventually(async () => expect(await statusOf(path)).toBe(404));
    expect((await visit(path)).status).not.toBe(200);
    if (!by.isClosed) expect(['not-found', 'plugin-off']).toContain(codeOf(await call(panelId, 'about', {}, {}, by)));
  };

  const closed = await open();
  expect(await statusOf(closed.path)).toBe(200);
  expect(await refusal('closeFarPanel', { panelId: closed.panelId })).toBe('ok');
  expect(await refusal('closeFarPanel', { panelId: closed.panelId })).toBe('ok');
  await isGone(closed);
  const asApp = await open();
  expect(await refusal('panelClosed', { panelId: asApp.panelId })).toBe('ok');
  await isGone(asApp);

  const switched = await open();
  await switchOn(false);
  await isGone(switched);
  await switchOn();

  const turnedOff = await open();
  await here.ask('setPlugin', { pluginId: 'guest', isOn: false });
  await isGone(turnedOff);
  await here.ask('setPlugin', { pluginId: 'guest', isOn: true });
  await isGone(turnedOff); // It does not come back with it.

  // Another version that asks for no more: the switch stays, and its open panels end.
  const updated = await open();
  await install({ version: '2' });
  await isGone(updated);
  expect(guest().isDrawnAfar).toBe(true);

  const removed = await open();
  await here.ask('removePlugin', { pluginId: 'guest' });
  await isGone(removed);
  await here.ask('undoRemovePlugin', { pluginId: 'guest' });
  expect(guest().isDrawnAfar).toBe(false);
  await switchOn();

  const lost = await open();
  phone.socket.terminate();
  await isGone(lost);

  const second = await pair(here);
  const tablet = await connected(new RemoteClient(address, second.headers));
  const ofTablet = await open(tablet);
  await here.ask('removeDevice', { deviceId: second.id });
  await eventually(() => expect(tablet.isClosed).toBe(true));
  await isGone(ofTablet, tablet);

  phone = await connected(new RemoteClient(address, device.headers));
  const atOff = await open();
  await here.ask('setRemote', { isOn: false });
  await eventually(() => expect(phone.isClosed).toBe(true));
  await turnOn(here);
  await isGone(atOff);
});

test('a panel asks with its id alone: the engine says who it is, and the rights are as on the computer', async () => {
  await install();
  await switchOn();
  const { panelId } = await open();
  expect(await call(panelId, 'about')).toMatchObject({ ok: true, value: { value: { project: { id: projectId } } } });

  const from = { pluginId: 'guest', hash: guest().hash, projectId, chatId: null };
  expect(codeOf(await call(panelId, 'about', {}, { from }))).toBe('only-there');
  expect(await refusal('callPlugin', { pluginId: 'puffin', name: 'about', params: {}, from })).toBe('only-there');
  expect(await refusal('callPlugin', { pluginId: 'puffin', name: 'about', params: {}, byUser: true })).toBe('only-there');
  expect(await refusal('watchPlugin', { watchId: 'w', pluginId: 'puffin', topic: 'chats', params: {}, from })).toBe('only-there');
  expect(await refusal('watchPlugin', { watchId: 'w', pluginId: 'puffin', topic: 'chats', params: {}, byUser: true })).toBe('only-there');
  expect(codeOf(await call('no-such-panel', 'about'))).toBe('not-found');

  // Another device cannot use it, nor another connection of the same one.
  for (const other of [await connected(new RemoteClient(address, (await pair(here)).headers)), await connected(new RemoteClient(address, device.headers))]) {
    expect(codeOf(await call(panelId, 'about', {}, {}, other))).toBe('not-found');
    expect(await refusal('watchPlugin', { watchId: 'w', pluginId: 'puffin', topic: 'chats', params: {}, panelId }, other)).toBe('not-found');
    expect(await refusal('closeFarPanel', { panelId }, other)).toBe('ok');
    expect(await refusal('panelClosed', { panelId }, other)).toBe('ok');
  }
  expect(codeOf(await call(panelId, 'about'))).toBe('ok'); // Neither could close it.

  // What it did not ask for, what no plugin gets, and what is only for the app.
  expect(codeOf(await call(panelId, 'fetch', { url: 'https://example.com/' }))).toBe('no-access');
  expect(await refusal('callPlugin', { pluginId: 'files', name: 'find', params: { place: { kind: 'own', repositoryId: 'x' }, text: 'a' }, panelId })).toBe('no-access');
  expect(await refusal('callPlugin', { pluginId: 'terminal', name: 'write', params: { terminalId: 'x', text: 'x' }, panelId })).not.toBe('ok');
  expect(await refusal('callPlugin', { pluginId: 'browser', name: 'did', params: {}, panelId })).toBe('only-there');
  expect(await refusal('callPlugin', { pluginId: 'studio', name: 'did', params: {}, panelId })).toBe('only-there');
  expect(await refusal('watchPlugin', { watchId: 's', pluginId: 'studio', topic: 'preview', params: { chatId: 'x' }, panelId })).not.toBe('ok');

  // The page carries these out itself. Nothing of them shows on the computer.
  for (const [name, params] of [['notify', { text: 'Done' }], ['draft', { chatId: null, text: 'A draft' }], ['copy', { text: 'Copied' }]] as const) {
    expect(await call(panelId, name, params)).toMatchObject({ ok: true, value: { value: {} } });
  }
  expect(here.messages.filter((one) => one.type === 'change' && one.change.type === 'plugin-notice')).toEqual([]);

  // Both calls say the click of the user in the same way.
  expect(codeOf(await call(panelId, 'about', {}, { byUser: true }))).toBe('ok');
  expect(await refusal('watchPlugin', { watchId: 'chats', pluginId: 'puffin', topic: 'chats', params: {}, panelId, byUser: true })).toBe('ok');
  const values = () => phone.messages.filter((one) => one.type === 'plugin' && one.watchId === 'chats').length;
  await eventually(() => expect(values()).toBe(1));
  await here.ask('startChat', { projectId, agentId: 'fake', modelId: 'fake-large', effortId: 'high', text: 'Hello' });
  await eventually(() => expect(values()).toBeGreaterThan(1));
  await phone.request('closeFarPanel', { panelId });
  const before = values();
  await here.ask('startChat', { projectId, agentId: 'fake', modelId: 'fake-large', effortId: 'high', text: 'Again' });
  await eventually(() => expect(here.state.chats.size).toBe(2));
  await new Promise((resolve) => setTimeout(resolve, 300)); // Longer than changes of chats wait for each other.
  expect(values()).toBe(before);
});

test('a question to an agent ends with its panel and with its connection', async () => {
  await install();
  await switchOn();
  for (const end of ['close', 'lost'] as const) {
    const { panelId } = await open();
    const asking = call(panelId, 'ask', { text: 'Which colour has moss?' });
    await eventually(() => expect(here.state.pluginAsks).toMatchObject([{ pluginId: 'guest', panelId, state: 'asks' }]));
    if (end === 'close') {
      expect(codeOf(await call(panelId, 'about'))).toBe('busy'); // Nothing else until the user answered.
      await phone.request('closeFarPanel', { panelId });
      expect(await asking).toMatchObject({ ok: false, problem: { code: 'offline' } });
    } else phone.socket.terminate();
    await eventually(() => expect(here.state.pluginAsks).toEqual([]));
  }
});

test('from afar the code of plugins with slots runs for what is on the screen', async () => {
  expect(await refusal('showPlugins', { projectIds: [projectId] })).toBe('ok');
});

// ---- The choice ----

test('the switch goes back when an update asks something else, when it comes from elsewhere and after removal', () => {
  const store = new Store(mkdtempSync(join(source, 'store-')));
  const choices = new PluginChoices(store);
  const origin = { kind: 'folder', address: '/somewhere', branch: null } as const;
  const manifest = Manifest.parse(MANIFEST);
  const on = () => choices.setDrawnAfar(manifest, origin, true);
  const after = (change: object, from: Parameters<PluginChoices['settle']>[1] = origin, isRemoved = false) => {
    on();
    choices.settle(Manifest.parse({ ...MANIFEST, ...change }), from, isRemoved);
    return choices.isDrawnAfar('guest');
  };
  expect(choices.isDrawnAfar('guest')).toBe(false);
  expect(after({})).toBe(true);
  expect(after({ version: '2' })).toBe(true);
  expect(after({ permissions: [...MANIFEST.permissions, 'chats:read'] })).toBe(false);
  expect(after({ permissions: ['chats:status'] })).toBe(false);
  expect(after({ description: 'Does something else.' })).toBe(false);
  const site = (...hosts: string[]) => ({ right: 'network', hosts });
  expect(after({ permissions: [...MANIFEST.permissions, site('api.example.com')] })).toBe(false);
  expect(after({ keys: [{ id: 'k', host: 'api.example.com' }], permissions: [...MANIFEST.permissions, site('api.example.com')] })).toBe(false);
  expect(after({}, { ...origin, address: '/elsewhere' })).toBe(false);
  expect(after({}, origin, true)).toBe(false);
  expect(choices.isAfarLapsed('guest')).toBe(false); // Removed and brought back is no update.
  // That an update turned it off is said, until the user chooses again.
  after({ description: 'Does something else.' });
  expect(choices.isAfarLapsed('guest')).toBe(true);
  choices.settle(Manifest.parse({ ...MANIFEST, description: 'Does something else.' }), origin);
  expect(choices.isAfarLapsed('guest')).toBe(true);
  on();
  expect(choices.isAfarLapsed('guest')).toBe(false);
  on();
  choices.forget('guest');
  expect(choices.isDrawnAfar('guest')).toBe(false);
  on();
  choices.setDrawnAfar(manifest, origin, false);
  expect(choices.isDrawnAfar('guest')).toBe(false);

  // What was kept before there was a switch reads as off, and keeps the rest.
  store.setSetting('plugin-choices', JSON.stringify({ guest: { origin, tools: {}, accounts: {}, asksFreely: { stamp: 'x' } } }));
  expect([choices.isDrawnAfar('guest'), choices.asksFirst('guest')]).toEqual([false, false]);
  store.close();
});
