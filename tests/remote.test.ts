import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { connect, createServer, type Server } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { HEARTBEAT } from '../src/engine/remote/door.ts';
import { PAIRING } from '../src/engine/remote/pairing.ts';
import { TailscaleWay } from '../src/engine/remote/tailscale.ts';
import { rescue } from '../src/engine/rescue.ts';
import { Store } from '../src/engine/store.ts';
import { PROOF_HEADER, PROTOCOL_VERSION, STUDIO, type Attachment, type Method, type Paired, type Params, type Reply } from '../src/protocol/index.ts';
import { FakeAgent } from '../src/engine/agents/fake.ts';
import { eventually, folder, online, quit, replaced, start, startChat, stop, until } from './engine-client.ts';
import { HOST, playTailscale } from './played-tailscale.ts';
import { ask, connected, pair, pairWith, RemoteClient, turnOn } from './remote-client.ts';

const codeOf = (reply: Reply<Method> | null) => (reply && !reply.ok ? reply.problem.code : null);
const stay = async () => new Promise((resolve) => setTimeout(resolve, 150));
const beat = { ...HEARTBEAT };
const lasts = PAIRING.lasts;
const others: Server[] = [];
afterEach(() => {
  Object.assign(HEARTBEAT, beat);
  PAIRING.lasts = lasts;
  for (const one of others.splice(0)) one.close();
});
const everythingStored = () => readdirSync(folder).filter((name) => /^puffin\.db/.test(name)).map((name) => readFileSync(join(folder, name), 'latin1')).join('');

// ---- Pairing ----

test('a page pairs with the code once, and comes back with its cookie', async () => {
  const here = await online();
  expect(here.state.remote).toMatchObject({ isOn: false, state: 'off', address: null, devices: [] });
  expect(await here.request('startPairing', {})).toMatchObject({ problem: { code: 'remote-off' } });
  const address = await turnOn(here);
  const { code, link, endsAt } = await here.ask('startPairing', {});
  expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}$/);
  expect(link).toBe(`${address}/#pair=${code}`);
  await eventually(() => expect(here.state.remote.pairingEndsAt).toBe(endsAt));

  const answer = await pairWith(address, { code: ` ${code.toLowerCase().replace('-', ' ')}`, name: ' Phone ', kind: 'browser' });
  expect(answer.json).toMatchObject({ ok: true, value: { name: 'Phone', token: null } });
  const [cookie] = answer.headers['set-cookie']!;
  expect(cookie).toMatch(/^__Host-puffin-[0-9a-f]{8}=[\w-]{43}; Path=\/; Max-Age=\d+; HttpOnly; Secure; SameSite=Strict$/);
  await eventually(() => expect(here.state.remote).toMatchObject({ pairingEndsAt: null, devices: [{ name: 'Phone', kind: 'browser', isConnected: false, lastSeenAt: null }] }));
  expect(codeOf((await pairWith(address, { code, name: 'Other', kind: 'browser' })).json)).toBe('wrong-code');

  const { proof } = (answer.json as Reply<never> & { value: Paired }).value;
  expect(proof).toMatch(/^[\w-]{43}$/);
  const headers = { cookie: cookie!.split(';')[0]!, origin: address, [PROOF_HEADER]: proof! };
  const me = await ask(address, '/me', { headers });
  expect(me.json).toMatchObject({ ok: true, value: { name: 'Phone', protocol: PROTOCOL_VERSION, build: 'test' } });
  expect(me.headers['set-cookie']![0]).toBe(cookie); // It lasts longer again.
  const phone = await connected(new RemoteClient(address, headers));
  await eventually(() => expect(here.state.remote.devices[0]).toMatchObject({ isConnected: true }));
  expect(phone.state.remote.devices).toHaveLength(1);
  phone.socket.close();
  await eventually(() => expect(here.state.remote.devices[0]).toMatchObject({ isConnected: false, lastSeenAt: expect.any(Number) as number }));
  expect((await ask(address, '/me', { headers })).status).toBe(200);
});

test('another client gets a token once, and neither it nor a code is written down anywhere', async () => {
  const said = vi.spyOn(console, 'error').mockImplementation(() => {});
  const here = await online();
  const address = await turnOn(here);
  const { code } = await here.ask('startPairing', {});
  const answer = await pairWith(address, { code, name: 'Laptop', kind: 'app', wantsToken: true });
  const { token } = (answer.json as Reply<never> & { value: Paired }).value;
  expect(token).toMatch(/^[\w-]{43}$/);
  expect(answer.headers['set-cookie']).toBeUndefined();
  const laptop = await connected(new RemoteClient(address, { authorization: `Bearer ${token}` }));
  expect(laptop.state.remote.devices).toMatchObject([{ kind: 'app', isConnected: true }]);
  // What is for a program does not count as the cookie of a page, and the other way round.
  const page = await pair(here);
  const proof = page.headers[PROOF_HEADER]!;
  const [name, secret] = page.headers.cookie!.split('=');
  expect((await ask(address, '/me', { headers: { cookie: `${name}=${token}`, origin: address } })).status).toBe(401);
  expect((await ask(address, '/me', { headers: { authorization: `Bearer ${secret}` } })).status).toBe(401);
  const stored = everythingStored();
  expect(stored).toContain('Laptop');
  for (const one of [token!, secret!, proof, code, code.replace('-', '')]) {
    expect(stored).not.toContain(one);
    expect(JSON.stringify([here.messages.filter(({ type }) => type !== 'reply'), laptop.messages, said.mock.calls])).not.toContain(one);
  }
  said.mockRestore();
});

test('a code ends after its time, when it is cancelled, when a new one comes, and with too many tries', async () => {
  const here = await online();
  const address = await turnOn(here);
  const tryIt = async (code: string) => codeOf((await pairWith(address, { code, name: 'Phone', kind: 'browser' })).json);
  const { code: first } = await here.ask('startPairing', {});
  const { code: second } = await here.ask('startPairing', {});
  expect(await tryIt(first)).toBe('wrong-code');
  await here.ask('cancelPairing', {});
  expect(await tryIt(second)).toBe('wrong-code');
  PAIRING.lasts = 50;
  const { code: third } = await here.ask('startPairing', {});
  await eventually(() => expect(here.state.remote.pairingEndsAt).toBeNull());
  expect(await tryIt(third)).toBe('wrong-code');
  PAIRING.lasts = lasts;
  const { code: last } = await here.ask('startPairing', {});
  for (let count = 0; count < 10; count++) expect(await tryIt('00000-00000')).toBe('wrong-code');
  await eventually(() => expect(here.state.remote.pairingEndsAt).toBeNull());
  expect(await tryIt(last)).toBe('wrong-code');
  expect(here.state.remote.devices).toEqual([]);
});

test('a code is of the connection that asked for it, and goes with that and with a device that is removed', async () => {
  const here = await online();
  const address = await turnOn(here);
  const phone = await pair(here);
  const tablet = await pair(here);
  const tryIt = async (code: string, name: string) => codeOf((await pairWith(address, { code, name, kind: 'browser' })).json);
  // Closed or loaded again, no window shows it any more.
  const afar = await connected(new RemoteClient(address, phone.headers));
  const asked = async (client: RemoteClient) => {
    const reply = await client.request('startPairing', {});
    if (!reply.ok) throw new Error(reply.problem.message);
    return reply.value.code;
  };
  const first = await asked(afar);
  afar.socket.close();
  await eventually(() => expect(here.state.remote.pairingEndsAt).toBeNull());
  expect(await tryIt(first, 'A')).toBe('wrong-code');
  // Who comes later keeps theirs: neither another window nor an earlier dialog of the same one ends it.
  const again = await connected(new RemoteClient(address, phone.headers));
  const second = await asked(again);
  const { code: third } = await here.ask('startPairing', {});
  const { code: fourth } = await here.ask('startPairing', {});
  await again.request('cancelPairing', { code: second });
  await again.request('cancelPairing', {});
  await here.ask('cancelPairing', { code: third });
  again.socket.close();
  await eventually(() => expect(again.isClosed).toBe(true));
  await stay();
  expect(await tryIt(fourth, 'B')).toBeNull();
  const { code: fifth } = await here.ask('startPairing', {});
  await here.ask('cancelPairing', { code: fifth.toLowerCase() });
  expect(await tryIt(fifth, 'C')).toBe('wrong-code');
  // A device that saw a code does not come back with it.
  const { code: last } = await here.ask('startPairing', {});
  await here.ask('removeDevice', { deviceId: tablet.id });
  expect(await tryIt(last, 'D')).toBe('wrong-code');
});

test('the cookie alone, which a browser also sends to other ports of this computer, gives no hold on it', async () => {
  const here = await online();
  const address = await turnOn(here);
  const { id, headers } = await pair(here);
  const { headers: others } = await pair(here);
  const { [PROOF_HEADER]: proof, ...cookie } = headers;
  for (const wrong of [cookie, { ...cookie, [PROOF_HEADER]: '' }, { ...cookie, [PROOF_HEADER]: others[PROOF_HEADER]! }, { ...cookie, [PROOF_HEADER]: cookie.cookie!.split('=')[1]! }]) {
    const socket = new RemoteClient(address, wrong);
    await eventually(() => expect(socket.status).toBe(401));
    expect((await ask(address, '/files', { method: 'POST', headers: { ...wrong, 'content-type': 'application/octet-stream', 'x-file-name': 'x' }, body: 'x' })).status).toBe(401);
  }
  // It says who it is, never with the proof, and a page that sends a wrong one hears that it has to pair again.
  const me = await ask(address, '/me', { headers: cookie });
  expect(me.status).toBe(200);
  expect(JSON.stringify([me.headers, me.json])).not.toContain(proof);
  expect((await ask(address, '/me', { headers: { ...cookie, [PROOF_HEADER]: '' } })).status).toBe(401);
  // Pairing again with the same cookie, such as after the browser emptied its storage, gives another place and not a second one.
  const { code } = await here.ask('startPairing', {});
  const before = here.state.remote.devices.find((one) => one.id === id)!;
  expect((await pairWith(address, { code, name: before.name, kind: 'browser' }, { cookie: cookie.cookie! })).json.ok).toBe(true);
  await eventually(() => expect(here.state.remote.devices).toHaveLength(2));
  expect(here.state.remote.devices.map((one) => one.id)).not.toContain(id);
  expect((await ask(address, '/me', { headers })).status).toBe(401);
});

test('no two devices have the same name, and the code still counts after that', async () => {
  const here = await online();
  const address = await turnOn(here);
  const one = await pair(here);
  await here.ask('renameDevice', { deviceId: one.id, name: 'Phone' });
  const { code } = await here.ask('startPairing', {});
  expect(codeOf((await pairWith(address, { code: '00000-00000', name: 'phone', kind: 'browser' })).json)).toBe('wrong-code'); // Who has no code hears nothing of names.
  expect(codeOf((await pairWith(address, { code, name: 'phone', kind: 'browser' })).json)).toBe('invalid');
  expect((await pairWith(address, { code, name: 'Tablet', kind: 'browser' })).json.ok).toBe(true);
  await eventually(() => expect(here.state.remote.devices.map(({ name }) => name)).toEqual(['Phone', 'Tablet']));
  expect(codeOf(await here.request('renameDevice', { deviceId: one.id, name: 'TABLET' }))).toBe('invalid');
  expect(codeOf(await here.request('renameDevice', { deviceId: 'gone', name: 'X' }))).toBe('not-found');
});

// ---- Who is not let in ----

test('a request for another name, from another page or from the internet is refused, everywhere and before anything else', async () => {
  const here = await online();
  const address = await turnOn(here);
  writeWeb();
  const { headers } = await pair(here);
  const { code } = await here.ask('startPairing', {});
  const { port } = new URL(address);
  const wrong: Record<string, [Record<string, string>, number]> = {
    'another name for this computer': [{ host: `evil.example:${port}` }, 421],
    localhost: [{ host: `localhost:${port}` }, 421],
    'no port': [{ host: '127.0.0.1' }, 421],
    'another page': [{ origin: 'https://evil.example' }, 403],
    'another port': [{ origin: 'http://127.0.0.1:1' }, 403],
    'a page of nobody': [{ origin: 'null' }, 403],
    Funnel: [{ 'tailscale-funnel-request': '?1' }, 403],
  };
  const pairBody = JSON.stringify({ code, name: 'X', kind: 'browser' });
  for (const [name, [more, status]] of Object.entries(wrong)) {
    const given = { ...headers, ...more };
    for (const path of ['/', '/me', '/files/x']) expect([name, path, (await ask(address, path, { headers: given })).status]).toEqual([name, path, status]);
    expect((await ask(address, '/pair', { method: 'POST', headers: { ...given, 'content-type': 'application/json' }, body: pairBody })).status).toBe(status);
    expect((await ask(address, '/files', { method: 'POST', headers: { ...given, 'content-type': 'application/octet-stream', 'x-file-name': 'x' }, body: 'x' })).status).toBe(status);
    const socket = new RemoteClient(address, given);
    await eventually(() => expect([name, socket.status]).toEqual([name, status]));
  }
  // The browser says itself that a page of the same network, but of another computer, asks.
  for (const site of ['same-site', 'cross-site']) {
    expect((await ask(address, '/me', { headers: { cookie: headers.cookie!, 'sec-fetch-site': site } })).status).toBe(403);
    expect((await ask(address, '/', { headers: { 'sec-fetch-site': site } })).status).toBe(200); // A link to the page itself is fine.
  }
  expect(here.state.remote.devices).toHaveLength(1);
});

test('what a browser would do for another page without saying from where does not count either', async () => {
  const here = await online();
  const address = await turnOn(here);
  const { headers: { cookie } } = await pair(here);
  const { code } = await here.ask('startPairing', {});
  const socket = new RemoteClient(address, { cookie: cookie! });
  await eventually(() => expect(socket.status).toBe(403));
  const body = JSON.stringify({ code, name: 'X', kind: 'browser' });
  expect((await ask(address, '/pair', { method: 'POST', headers: { 'content-type': 'application/json' }, body })).status).toBe(403);
  expect((await ask(address, '/pair', { method: 'POST', headers: { 'content-type': 'text/plain', origin: address }, body })).status).toBe(415);
  expect((await ask(address, '/files', { method: 'POST', headers: { cookie: cookie!, 'content-type': 'application/octet-stream', 'x-file-name': 'x' }, body: 'x' })).status).toBe(403);
  const asked = await ask(address, '/me', { method: 'OPTIONS', headers: { origin: address, 'access-control-request-method': 'POST' } });
  expect(asked.status).toBe(405);
  expect(Object.keys(asked.headers).filter((name) => name.startsWith('access-control'))).toEqual([]);
});

test('who is not paired gets nothing, whatever Tailscale says of them', async () => {
  const here = await online();
  const address = await turnOn(here);
  for (const headers of [{}, { cookie: '__Host-puffin-00000000=x' }, { authorization: `Bearer ${'x'.repeat(43)}` }, { authorization: 'Basic eDp4' }, { 'tailscale-user-login': 'user@example.com' }] as Record<string, string>[]) {
    expect(await ask(address, '/me', { headers })).toMatchObject({ status: 401, json: { ok: false, problem: { code: 'not-paired' } } });
    expect((await ask(address, '/files/x', { headers })).status).toBe(401);
    const socket = new RemoteClient(address, { ...headers, origin: address });
    await eventually(() => expect(socket.status).toBe(401));
  }
  expect((await ask(address, '/pair', { method: 'POST', headers: { 'content-type': 'application/json', origin: address }, body: `"${'x'.repeat(20_000)}"` })).status).toBe(413);
});

test('it listens on this computer only', async () => {
  const listening = vi.spyOn((await import('node:http')).Server.prototype, 'listen');
  const here = await online();
  const address = await turnOn(here);
  expect(new URL(address).hostname).toBe('127.0.0.1');
  const [given] = listening.mock.calls.map(([first]) => first as unknown).filter((one) => typeof one === 'object');
  expect(given).toMatchObject({ host: '127.0.0.1' });
  listening.mockRestore();
});

// ---- What they can do ----

test('a device sees and does what the window does, and gets only what it missed after a break', async () => {
  const here = await online();
  const address = await turnOn(here);
  const { headers } = await pair(here);
  const phone = await connected(new RemoteClient(address, headers));
  const chatId = await startChat(here, 'question');
  await until(here, chatId, 'Has a question');
  await eventually(() => expect(phone.state.chats.get(chatId)).toEqual(here.state.chats.get(chatId)));
  expect((await phone.request('setSafeguard', { id: 'push', isOn: false })).ok).toBe(true);
  await eventually(() => expect(here.state.safeguards.find(({ id }) => id === 'push')).toMatchObject({ isOn: false }));
  phone.socket.terminate();
  expect((await here.request('stopTurn', { chatId })).ok).toBe(true);
  await until(here, chatId, 'Stopped');
  const back = new RemoteClient(address, headers, {}, phone);
  await eventually(() => expect(back.messages[0]).toMatchObject({ type: 'welcome', snapshot: null }));
  await eventually(() => expect(back.state.chats.get(chatId)!.turns).toEqual(here.state.chats.get(chatId)!.turns));
});

test('what belongs to the app on this computer is closed from afar, and open here', async () => {
  const here = await online();
  const address = await turnOn(here);
  const phone = await connected(new RemoteClient(address, (await pair(here)).headers));
  const from = { pluginId: 'moss', projectId: 'p' } as never;
  const closed: { [M in Method]?: Params<M>[] } = {
    bindPluginKey: [{ pluginId: 'x', keyId: 'x', hash: 'x' }],
    putPluginKey: [{ pluginId: 'x', keyId: 'x', binding: 'x', key: 'a-key-of-some-service', sealed: 'x' }],
    closedPluginKeys: [{}],
    openPluginKeys: [{ keys: [] }],
    beginPluginSignIn: [{ pluginId: 'x', accountId: 'x', hash: 'x', port: 5000 }],
    answerPluginSignIn: [{ signInId: 'x', address: 'x', sealed: 'x' }],
    cancelPluginSignIn: [{ signInId: 'x' }],
    closedPluginAccounts: [{}],
    openPluginAccounts: [{ accounts: [] }],
    leaveOutPlugins: [{ isOut: true }],
    pluginFailed: [{ pluginId: 'x', hash: 'x', message: 'x' }],
    panelClosed: [{ panelId: 'x' }],
    showPlugins: [{ projectIds: [] }],
    callPlugin: [
      { pluginId: 'browser', name: 'did', params: {} }, { pluginId: STUDIO, name: 'did', params: {} },
      { pluginId: 'git', name: 'x', params: {}, byUser: false }, { pluginId: 'git', name: 'x', params: {}, panelId: 'x' }, { pluginId: 'git', name: 'x', params: {}, from },
    ],
    watchPlugin: [{ watchId: 'x', pluginId: 'browser', topic: 'work', params: {} }, { watchId: 'x', pluginId: STUDIO, topic: 'work', params: {} }, { watchId: 'x', pluginId: 'git', topic: 'x', params: {}, panelId: 'x' }],
  };
  for (const [method, all] of Object.entries(closed)) for (const params of all) {
    const reply = await phone.request(method as Method, params as never);
    if (codeOf(reply) === 'invalid' && 'from' in params) continue; // Not even one that the engine would know.
    expect([method, codeOf(reply)]).toEqual([method, 'only-there']);
  }
  expect((await here.request('closedPluginKeys', {})).ok).toBe(true);
  expect((await phone.request('watchPlugin', { watchId: 'x', pluginId: 'files', topic: 'nothing', params: {} }))).toMatchObject({ problem: { code: 'invalid' } }); // It got as far as the plugin.
});

test('another build or protocol never replaces the engine from afar', async () => {
  const here = await online();
  const address = await turnOn(here);
  const page = await pair(here);
  const program = await pair(here, true);
  const refused = async (headers: Record<string, string>, hello: object) => {
    const client = new RemoteClient(address, headers, hello);
    await eventually(() => expect(client.isClosed).toBe(true));
    return client.refused?.code;
  };
  expect(await refused(page.headers, { build: 'newer' })).toBe('page-outdated');
  expect(await refused(page.headers, { protocol: 1 })).toBe('page-outdated');
  expect(await refused(program.headers, { protocol: 1 })).toBe('other-version');
  await connected(new RemoteClient(address, program.headers, { build: 'newer' }));
  await stay();
  await stay();
  expect(replaced).not.toHaveBeenCalled();
});

// ---- Ending ----

test('a device that is removed is out at once, with all that it was doing', async () => {
  const here = await online();
  const address = await turnOn(here);
  const one = await pair(here);
  const other = await pair(here);
  const phone = await connected(new RemoteClient(address, one.headers));
  const silent = new RemoteClient(address, one.headers, null);
  const tablet = await connected(new RemoteClient(address, other.headers));
  await eventually(() => expect(silent.socket.readyState).toBe(silent.socket.OPEN));
  // Halfway a file.
  const { hostname, port } = new URL(address);
  const upload = connect(Number(port), hostname);
  let isCut = false;
  upload.on('error', () => {}).on('close', () => (isCut = true));
  upload.write(`POST /files HTTP/1.1\r\nHost: ${hostname}:${port}\r\nOrigin: ${address}\r\nCookie: ${one.headers.cookie}\r\n${PROOF_HEADER}: ${one.headers[PROOF_HEADER]}\r\nContent-Type: application/octet-stream\r\nX-File-Name: a.txt\r\nContent-Length: 1000\r\n\r\nstart`);
  const made = () => readdirSync(join(`${folder}-files`, 'new')).length;
  await eventually(() => expect(made()).toBe(1));

  await here.ask('removeDevice', { deviceId: one.id });
  await eventually(() => expect([phone.isClosed, silent.isClosed, isCut]).toEqual([true, true, true]));
  expect(phone.refused?.code).toBe('not-paired');
  const { length } = phone.messages;
  await until(here, await startChat(here, 'Hello'), 'Done');
  expect(phone.messages).toHaveLength(length);
  await eventually(() => expect(made()).toBe(0));
  expect((await ask(address, '/me', { headers: one.headers })).status).toBe(401);
  const again = new RemoteClient(address, one.headers);
  await eventually(() => expect(again.status).toBe(401));
  expect(tablet.isClosed).toBe(false);
  await eventually(() => expect(tablet.state.remote.devices.map(({ id }) => id)).toEqual([other.id]));
  // It can also take itself out.
  void tablet.request('removeDevice', { deviceId: other.id });
  await eventually(() => expect(tablet.refused?.code).toBe('not-paired'));
  // Also without a connection, which the app does when it forgets a Mac. A page of somebody else cannot do it.
  const laptop = await pair(here);
  const { cookie } = laptop.headers;
  expect((await ask(address, '/me', { method: 'DELETE', headers: { cookie: cookie! } })).status).toBe(403);
  expect((await ask(address, '/me', { method: 'DELETE', headers: { ...laptop.headers, origin: 'https://example.com' } })).status).toBe(403);
  await eventually(() => expect(here.state.remote.devices).toHaveLength(1));
  const gone = await ask(address, '/me', { method: 'DELETE', headers: laptop.headers });
  expect(gone.json).toMatchObject({ ok: true });
  expect(gone.headers['set-cookie']![0]).toContain('=; Path=/; Max-Age=0;');
  await eventually(() => expect(here.state.remote.devices).toEqual([]));
  expect((await ask(address, '/me', { method: 'DELETE', headers: laptop.headers })).status).toBe(401);
});

test('turned off, everybody is out and the port is closed; turned on again the devices are still paired', async () => {
  const here = await online();
  const address = await turnOn(here);
  const { headers } = await pair(here);
  const phone = await connected(new RemoteClient(address, headers));
  await here.ask('startPairing', {});
  await here.ask('setRemote', { isOn: false });
  await eventually(() => expect(phone).toMatchObject({ isClosed: true, refused: { code: 'remote-off' } }));
  await eventually(() => expect(here.state.remote).toMatchObject({ isOn: false, state: 'off', address: null, pairingEndsAt: null, devices: [{ isConnected: false }] }));
  await expect(ask(address, '/me', { headers })).rejects.toThrow('ECONNREFUSED');
  // Quickly off and on ends as the last one says.
  for (const isOn of [true, false, true, false, true]) void here.request('setRemote', { isOn });
  await eventually(() => expect(here.state.remote.state).toBe('on'));
  expect(here.state.remote.address).toBe(address);
  await connected(new RemoteClient(address, headers));
});

test('a silent phone goes, one that answers stays, and so does the rest of what is asked of a connection', async () => {
  Object.assign(HEARTBEAT, { every: 40, rounds: 3 });
  const here = await online();
  const address = await turnOn(here);
  const { headers } = await pair(here);
  const dead = new RemoteClient(address, headers, {}, undefined, { autoPong: false });
  const alive = await connected(new RemoteClient(address, headers));
  await eventually(() => expect(dead.isClosed).toBe(true));
  await stay();
  expect(alive.isClosed).toBe(false);
  alive.write({ type: 'ping' });
  await eventually(() => expect(alive.messages.at(-1)).toEqual({ type: 'pong' }));
  alive.socket.send(Buffer.from('{"type":"ping"}'));
  await eventually(() => expect(alive.isClosed).toBe(true));
  const wrong = await connected(new RemoteClient(address, headers));
  wrong.socket.send('no JSON');
  await eventually(() => expect(wrong.isClosed).toBe(true));
});

test('many connections of one device leave room for others, and never lock out the window', async () => {
  const here = await online();
  const address = await turnOn(here);
  const { headers } = await pair(here);
  const other = await pair(here);
  const all = Array.from({ length: 12 }, () => new RemoteClient(address, headers));
  await eventually(() => expect(all.filter(({ status }) => status === 429)).toHaveLength(4));
  await eventually(() => expect(all.filter(({ state }) => state.connection === 'online')).toHaveLength(8));
  await connected(new RemoteClient(address, other.headers));
  expect((await online()).state.connection).toBe('online');
  for (const one of all) one.socket.terminate();
  await eventually(() => expect(here.state.remote.devices[0]!.isConnected).toBe(false));
  await connected(new RemoteClient(address, headers));
});

// ---- Files and pages ----

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

test('a file goes in and comes out, whole or in parts, and never as a page', async () => {
  const here = await online();
  const address = await turnOn(here);
  const { headers } = await pair(here);
  const add = async (name: string, body: Buffer | string) => {
    const answer = await ask(address, '/files', { method: 'POST', headers: { ...headers, 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(name) }, body });
    expect(answer.status).toBe(200);
    return (answer.json as unknown as { value: { file: Attachment; video: string | null } }).value.file;
  };
  const large = Buffer.alloc(3_000_000, 'abcdefghij');
  const text = await add('../Notes “één”.txt', large);
  expect(text).toMatchObject({ name: 'Notes “één”.txt', kind: 'file', type: 'text/plain', bytes: large.length });
  const whole = await ask(address, `/files/${text.id}`, { headers });
  expect(whole.body.equals(large)).toBe(true);
  expect(whole.headers).toMatchObject({
    'content-type': 'application/octet-stream', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store',
    'content-disposition': `attachment; filename="Notes ___n_.txt"; filename*=UTF-8''Notes%20%E2%80%9C%C3%A9%C3%A9n%E2%80%9D.txt`,
    'content-security-policy': expect.stringMatching(/default-src 'none'.*sandbox$/) as string,
  });
  const part = await ask(address, `/files/${text.id}`, { headers: { ...headers, range: 'bytes=5-9' } });
  expect(part).toMatchObject({ status: 206, headers: { 'content-range': `bytes 5-9/${large.length}` } });
  expect(part.body.toString()).toBe('fghij');
  expect((await ask(address, `/files/${text.id}`, { headers: { ...headers, range: `bytes=${large.length}-` } })).status).toBe(416);
  expect((await ask(address, `/files/${text.id}`, { method: 'HEAD', headers })).body).toHaveLength(0);

  for (const [name, body] of [['x.html', '<script>1</script>'], ['x.svg', '<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>'], ['empty.txt', '']] as const) {
    const { id } = await add(name, body);
    const got = await ask(address, `/files/${id}`, { headers });
    expect(got.headers).toMatchObject({ 'content-type': 'application/octet-stream', 'content-disposition': expect.stringMatching(/^attachment;/) as string });
    expect(got.body.toString()).toBe(body);
  }
  const picture = await add('dot.png', PNG);
  expect((await ask(address, `/files/${picture.id}`, { headers })).headers).toMatchObject({ 'content-type': 'image/png', 'content-disposition': expect.stringMatching(/^inline;/) as string });
  for (const path of ['/files/nothing', '/files/..%2f..%2fpuffin.db', '/files/../puffin.db']) expect((await ask(address, path, { headers })).status).toBe(404);
  expect((await ask(address, '/files', { method: 'POST', headers: { ...headers, 'content-type': 'application/octet-stream', 'x-file-name': 'x', 'content-length': '500000001' }, body: 'x' }).catch(() => null))?.json).toMatchObject({ problem: { code: 'invalid' } });
  expect((await ask(address, '/files', { method: 'POST', headers: { ...headers, 'content-type': 'application/octet-stream' }, body: 'x' })).json).toMatchObject({ problem: { code: 'invalid' } });
});

const writeWeb = () => {
  mkdirSync(join(folder, 'web', 'assets'), { recursive: true });
  writeFileSync(join(folder, 'web', 'index.html'), '<!doctype html>');
  writeFileSync(join(folder, 'web', 'assets', 'index-abc.js'), '1');
  writeFileSync(join(folder, 'web', 'assets', '.hidden.js'), '1');
  symlinkSync(join(folder, 'puffin.db'), join(folder, 'web', 'assets', 'link.txt'));
};

test('the web client comes from its folder and nothing else does, and it says so when it is not there', async () => {
  const here = await online();
  const address = await turnOn(here);
  const none = await ask(address, '/');
  expect([none.status, none.body.toString()]).toEqual([503, expect.stringContaining('not in this copy of Puffin')]);
  writeWeb();
  const page = await ask(address, '/?a=b');
  expect(page).toMatchObject({ status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer' } });
  const policy = String(page.headers['content-security-policy']);
  expect(policy).toContain("default-src 'none'; script-src 'self';");
  expect(policy).toContain("frame-ancestors 'none'");
  expect(policy).toContain(`connect-src 'self' ${address.replace('http', 'ws')};`);
  expect((await ask(address, '/assets/index-abc.js')).headers['cache-control']).toContain('immutable');
  for (const path of ['/../puffin.db', '/..%2fpuffin.db', '/assets/..%2f..%2fpuffin.db', '/assets/.hidden.js', '/assets/link.txt', '/%00', '/%', '//etc/hosts', '/assets/', '/assets/nothing.js', '/engine.key']) {
    expect([path, (await ask(address, path)).status]).toEqual([path, 404]);
  }
  expect((await ask(address, '/', { method: 'POST' })).status).toBe(405);
});

test('folders can be looked through and made, with links, and with those that do not open', async () => {
  const here = await online();
  const top = join(folder, 'top');
  for (const name of ['b/.git', 'a10', 'a9', '.hidden']) mkdirSync(join(top, name), { recursive: true });
  mkdirSync(join(top, 'closed'), { mode: 0o000 });
  writeFileSync(join(top, 'file.txt'), '');
  symlinkSync(join(top, 'b'), join(top, 'link'));
  symlinkSync(join(top, 'nowhere'), join(top, 'broken'));
  symlinkSync(join(top, 'file.txt'), join(top, 'to-file'));
  const { path, parent, folders } = await here.ask('listFolders', { path: `${top}/` });
  expect([path, parent]).toEqual([top, folder]);
  expect(folders.map(({ name, isRepository }) => [name, isRepository])).toEqual([['a9', false], ['a10', false], ['b', true], ['closed', false], ['link', true]]);
  expect(codeOf(await here.request('listFolders', { path: join(top, 'closed') }))).toBe('no-access');
  chmodSync(join(top, 'closed'), 0o700);
  expect(codeOf(await here.request('listFolders', { path: join(top, 'gone') }))).toBe('folder-missing');
  expect(codeOf(await here.request('listFolders', { path: join(top, 'file.txt') }))).toBe('folder-missing');
  expect(codeOf(await here.request('listFolders', { path: 'top' }))).toBe('invalid');
  expect((await here.ask('listFolders', { path: '/' })).parent).toBeNull();
  expect((await here.ask('listFolders', { path: null })).path).toBe(homedir());
  expect(await here.ask('makeFolder', { path: top, name: ' new one ' })).toEqual({ path: join(top, 'new one') });
  expect(existsSync(join(top, 'new one'))).toBe(true);
  for (const name of ['new one', '../out', '.git', 'a/b', '..', ' ']) expect([name, codeOf(await here.request('makeFolder', { path: top, name }))]).toEqual([name, 'invalid']);
});

// ---- The life of the engine ----

test('while it is on the engine stays, and it is on again after a restart, at the same address and with the same devices', async () => {
  stop();
  await start(0, new FakeAgent(), 200);
  const here = await online();
  const address = await turnOn(here);
  const { headers } = await pair(here);
  here.close();
  await new Promise((resolve) => setTimeout(resolve, 900));
  expect(replaced).not.toHaveBeenCalled();
  stop(); // As after a crash: nothing was put in order.
  await start(0, new FakeAgent(), 200);
  const back = await online();
  await eventually(() => expect(back.state.remote).toMatchObject({ isOn: true, state: 'on', address, devices: [{ isConnected: false }] }));
  await connected(new RemoteClient(address, headers));
  await back.ask('setRemote', { isOn: false });
  back.close();
  await eventually(() => expect(replaced).toHaveBeenCalledOnce());
});

describe('with Tailscale', () => {
  const begin = async (played: ReturnType<typeof playTailscale>) => {
    await start(0, new FakeAgent(), 200, undefined, [], undefined, { way: (memory) => new TailscaleWay(memory, played.programs) });
    return online();
  };
  test('it is only on once the address answers, and is turned off while it waits', async () => {
    stop();
    const played = playTailscale(folder);
    let answers = () => {};
    const visit = vi.fn(() => new Promise<void>((resolve) => (answers = resolve)));
    await start(0, new FakeAgent(), 200, undefined, [], undefined, { way: (memory) => new TailscaleWay(memory, played.programs, visit) });
    const here = await online();
    await here.ask('setRemote', { isOn: true });
    await eventually(() => expect(visit).toHaveBeenCalledWith(`https://${HOST}`));
    expect(here.state.remote).toMatchObject({ state: 'starting', address: null });
    expect(codeOf(await here.request('startPairing', {}))).not.toBeNull();
    await here.ask('setRemote', { isOn: false });
    await eventually(() => expect(played.read().serve).toEqual({}));
    answers();
    await stay();
    expect(here.state.remote).toMatchObject({ isOn: false, state: 'off' });
    await here.ask('setRemote', { isOn: true });
    await eventually(() => expect(here.state.remote).toMatchObject({ state: 'on', address: `https://${HOST}` }));
    expect(visit).toHaveBeenCalledOnce();
  }, 30_000);

  const target = (played: ReturnType<typeof playTailscale>) => (played.read().serve.Web?.[`${HOST}:443`]?.Handlers['/'] as { Proxy: string } | undefined)?.Proxy;

  test('it leads to the port, also when that was taken meanwhile, and goes when the engine makes room or is turned off', async () => {
    stop();
    const played = playTailscale(folder);
    let here = await begin(played);
    expect(await turnOn(here)).toBe(`https://${HOST}`);
    const first = target(played)!;
    // The name counts, and not the port.
    expect((await ask(first, '/me')).status).toBe(421);
    expect((await ask(first, '/me', { headers: { host: HOST } })).status).toBe(401);
    expect((await ask(first, '/me', { headers: { host: HOST, origin: first } })).status).toBe(403);
    const { link } = await here.ask('startPairing', {});
    expect(link).toMatch(new RegExp(`^https://${HOST}/#pair=`));
    here.close();
    stop();
    expect(target(played)).toBe(first);

    const other = createServer();
    others.push(other);
    await new Promise<void>((resolve) => other.listen(Number(new URL(first).port), '127.0.0.1', resolve));
    here = await begin(played);
    await eventually(() => expect(here.state.remote.state).toBe('on'));
    expect(target(played)).not.toBe(first);
    expect((await ask(target(played)!, '/me', { headers: { host: HOST } })).status).toBe(401);

    const { TestClient } = await import('./engine-client.ts');
    new TestClient({ build: 'newer' });
    await eventually(() => expect(replaced).toHaveBeenCalledOnce());
    expect(played.read().serve).toEqual({});
    here.close();
    stop();
    here = await begin(played);
    await eventually(() => expect(here.state.remote).toMatchObject({ isOn: true, state: 'on' }));
    await here.ask('setRemote', { isOn: false });
    await eventually(() => expect(played.read().serve).toEqual({}));
    expect(here.state.remote).toMatchObject({ state: 'off', problem: null });
  }, 30_000);

  test('a code ends when the address changes, and the next one leads to the new one', async () => {
    stop();
    const played = playTailscale(folder);
    const here = await begin(played);
    await turnOn(here);
    const { code, link } = await here.ask('startPairing', {});
    expect(link).toBe(`https://${HOST}/#pair=${code}`);
    // The user gives that address to something else, so Puffin goes to another port.
    const port = Number(new URL(target(played)!).port);
    played.change({ serve: { TCP: { 443: { HTTPS: true } }, Web: { [`${HOST}:443`]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:3000' } } } } } });
    await eventually(() => expect(here.state.remote).toMatchObject({ state: 'on', address: `https://${HOST}:8443`, pairingEndsAt: null }));
    const at = `http://127.0.0.1:${port}`;
    const tryIt = (code: string) => ask(at, '/pair', { method: 'POST', headers: { host: `${HOST}:8443`, origin: `https://${HOST}:8443`, 'content-type': 'application/json' }, body: JSON.stringify({ code, name: 'Phone', kind: 'browser' }) });
    expect(codeOf((await tryIt(code)).json)).toBe('wrong-code');
    const next = await here.ask('startPairing', {});
    expect(next.link).toBe(`https://${HOST}:8443/#pair=${next.code}`);
    await stay(); // It looks again, and nothing changed.
    expect((await tryIt(next.code)).status).toBe(200);
  }, 30_000);

  test('devices that were added at another address do not count at the new one, and stay while it is the same', async () => {
    stop();
    const played = playTailscale(folder);
    let here = await begin(played);
    await turnOn(here);
    const own = `https://${HOST}`;
    const at = () => target(played)!;
    const add = async (kind: 'browser' | 'app'): Promise<Record<string, string>> => {
      const { code } = await here.ask('startPairing', {});
      const answer = await ask(at(), '/pair', { method: 'POST', headers: { host: HOST, origin: own, 'content-type': 'application/json' }, body: JSON.stringify({ code, name: kind, kind, wantsToken: kind === 'app' }) });
      const { proof, token } = (answer.json as Reply<never> & { value: Paired }).value;
      return token ? { authorization: `Bearer ${token}` } : { cookie: answer.headers['set-cookie']![0]!.split(';')[0]!, [PROOF_HEADER]: proof! };
    };
    const devices = [await add('browser'), await add('app')];
    const me = (base: string, host: string) => Promise.all(devices.map(async (headers) => (await ask(base, '/me', { headers: { host, ...headers } })).status));
    expect(await me(at(), HOST)).toEqual([200, 200]);

    here.close();
    stop();
    here = await begin(played);
    await eventually(() => expect(here.state.remote).toMatchObject({ state: 'on', address: own }));
    expect(await me(at(), HOST)).toEqual([200, 200]);

    // Something else gets the address while Puffin is away, which only its database remembers then.
    const port = new URL(at()).port;
    here.close();
    stop();
    played.change({ serve: { TCP: { 443: { HTTPS: true } }, Web: { [`${HOST}:443`]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:3000' } } } } } });
    here = await begin(played);
    await eventually(() => expect(here.state.remote).toMatchObject({ state: 'on', address: `${own}:8443`, devices: [] }));
    expect(await me(`http://127.0.0.1:${port}`, `${HOST}:8443`)).toEqual([401, 401]);
  }, 30_000);

  test('the port stays taken and refuses everybody until nothing leads to it any more', async () => {
    stop();
    const played = playTailscale(folder);
    let here = await begin(played);
    await turnOn(here);
    const at = target(played)!;
    const { code } = await here.ask('startPairing', {});
    const refused = async () => {
      for (const [path, method] of [['/', 'GET'], ['/me', 'GET'], ['/pair', 'POST']] as const) {
        const answer = await ask(at, path, { method, headers: { host: HOST, origin: `https://${HOST}`, 'content-type': 'application/json' }, ...(method === 'POST' && { body: JSON.stringify({ code, name: 'X', kind: 'browser' }) }) });
        expect([path, answer.status]).toEqual([path, 503]);
      }
    };
    played.change({ serving: 'refuses' });
    await here.ask('setRemote', { isOn: false });
    await refused();
    await eventually(() => expect(here.state.remote.problem?.code).toBe('not-undone'));
    await refused();
    // Without a window it does not leave either. After a crash the next one takes the port again.
    here.close();
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(replaced).not.toHaveBeenCalled();
    stop();
    here = await begin(played);
    await eventually(() => expect(here.state.remote.problem?.code).toBe('not-undone'));
    await refused();
    const { calls } = played.read();
    played.change({ serving: 'slowly' });
    await eventually(() => expect(played.read().calls.length).toBeGreaterThan(calls.length)); // It is at it.
    await refused();
    await eventually(() => expect(here.state.remote.problem).toBeNull());
    expect(played.read().serve).toEqual({});
    await expect(ask(at, '/me')).rejects.toThrow('ECONNREFUSED');
  }, 30_000);

  test('when Puffin quits, the port is only let go after that too', async () => {
    stop();
    const played = playTailscale(folder);
    const here = await begin(played);
    await turnOn(here);
    const at = target(played)!;
    played.change({ serving: 'slowly' });
    let isOver = false;
    const quitting = quit().then(() => (isOver = true));
    await eventually(() => expect(played.read().calls.length).toBe(2));
    expect((await ask(at, '/me', { headers: { host: HOST } })).status).toBe(503);
    expect(isOver).toBe(false);
    await quitting;
    expect(played.read().serve).toEqual({});
    await expect(ask(at, '/me')).rejects.toThrow('ECONNREFUSED');
  }, 30_000);

  test('it says what is wrong and goes on by itself, and what it could not take away goes later', async () => {
    stop();
    const played = playTailscale(folder, { status: { BackendState: 'NeedsLogin' } });
    const here = await begin(played);
    await here.ask('setRemote', { isOn: true });
    await eventually(() => expect(here.state.remote).toMatchObject({ isOn: true, state: 'problem', address: null, problem: { code: 'signed-out' } }));
    expect(codeOf(await here.request('startPairing', {}))).toBe('remote-off');
    const { signedIn } = await import('./played-tailscale.ts');
    played.change({ status: signedIn });
    await eventually(() => expect(here.state.remote).toMatchObject({ state: 'on', problem: null }));
    played.change({ status: null });
    await here.ask('setRemote', { isOn: false });
    await eventually(() => expect(here.state.remote).toMatchObject({ isOn: false, state: 'off', problem: { code: 'not-undone' } }));
    played.change({ status: signedIn });
    await eventually(() => expect(here.state.remote).toMatchObject({ state: 'off', problem: null }));
    expect(played.read().serve).toEqual({});
  }, 30_000);
});

// ---- What is stored ----

test('devices survive a damaged database, and an unreadable setting is off', async () => {
  const here = await online();
  await turnOn(here);
  const { id } = await pair(here);
  here.close();
  stop();
  rescue(folder);
  const store = new Store(folder);
  expect(store.devices()).toMatchObject([{ id }]);
  expect(JSON.parse(store.setting('remote')!)).toMatchObject({ isOn: true });
  store.setSetting('remote', '{"isOn":');
  store.close();
  await start();
  expect((await online()).state.remote).toMatchObject({ isOn: false, state: 'off', devices: [{ id }] });
});
