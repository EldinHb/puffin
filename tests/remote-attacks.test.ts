import { connect } from 'node:net';
import { Server } from 'node:http';
import { join } from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import { FakeAgent } from '../src/engine/agents/fake.ts';
import { TailscaleWay, type Entry } from '../src/engine/remote/tailscale.ts';
import type { Method, Paired, Reply } from '../src/protocol/index.ts';
import { eventually, folder, online, start, startChat, stop, until } from './engine-client.ts';
import { HOST, playTailscale, signedIn } from './played-tailscale.ts';
import { ask, connected, pair, pairWith, RemoteClient, turnOn } from './remote-client.ts';

// What an attacker, bad luck or two devices at once can do. The rest is in remote.test.ts.

const codeOf = (reply: Reply<Method> | null) => (reply && !reply.ok ? reply.problem.code : null);
const stay = () => new Promise((resolve) => setTimeout(resolve, 200));

test('without remote use nothing listens for other devices', async () => {
  const listening = vi.spyOn(Server.prototype, 'listen');
  const here = await online();
  await stay();
  expect(listening).not.toHaveBeenCalled();
  expect(here.state.remote).toMatchObject({ isOn: false, state: 'off', address: null, problem: null });
  listening.mockRestore();
});

test('codes guessed from many connections at once are held to the limit, and the right one counts once', async () => {
  const here = await online();
  const address = await turnOn(here);
  await here.ask('startPairing', {});
  const guesses = await Promise.all(Array.from({ length: 60 }, (_, index) => pairWith(address, { code: '00000-00000', name: `X${index}`, kind: 'browser' })));
  const said = guesses.map(({ json }) => codeOf(json));
  expect(said.filter((one) => one === 'wrong-code')).toHaveLength(30);
  expect(said.filter((one) => one === 'too-many')).toHaveLength(30);
  expect(here.state.remote.devices).toEqual([]);
});

test('the right code sent by many at once makes one device', async () => {
  const here = await online();
  const address = await turnOn(here);
  const { code } = await here.ask('startPairing', {});
  const all = await Promise.all(Array.from({ length: 20 }, (_, index) => pairWith(address, { code, name: `X${index}`, kind: 'browser' })));
  expect(all.filter(({ json }) => json.ok)).toHaveLength(1);
  await eventually(() => expect(here.state.remote.devices).toHaveLength(1));
});

test('nothing that comes behind what ends a connection is done', async () => {
  const here = await online();
  const address = await turnOn(here);
  const { headers } = await pair(here);
  for (const [index, bad] of ['no JSON', '{"type":"hello"}', Buffer.from('x')].entries()) {
    const phone = await connected(new RemoteClient(address, headers));
    const name = `after-${index}`;
    // In one piece, as an attacker sends it: both are there when the first is read.
    const socket = (phone.socket as unknown as { _socket: { cork(): void; uncork(): void } })._socket;
    socket.cork();
    phone.socket.send(bad);
    void phone.request('makeFolder', { path: folder, name });
    socket.uncork();
    await eventually(() => expect(phone.isClosed).toBe(true));
    await stay();
    expect((await here.ask('listFolders', { path: folder })).folders.map((one) => one.name)).not.toContain(name);
  }
});

test('a message larger than a window may send ends that connection only', async () => {
  const here = await online();
  const address = await turnOn(here);
  const { headers } = await pair(here);
  const phone = await connected(new RemoteClient(address, headers));
  const other = await connected(new RemoteClient(address, headers));
  phone.socket.send('x'.repeat(33 * 1024 * 1024));
  await eventually(() => expect(phone.isClosed).toBe(true));
  other.write({ type: 'ping' });
  await eventually(() => expect(other.messages.at(-1)).toEqual({ type: 'pong' }));
});

test('who never finishes what they send is let go, and it does not keep others out', async () => {
  const here = await online();
  const address = await turnOn(here);
  const { headers } = await pair(here);
  const { hostname, port } = new URL(address);
  // Halfway the headers, and halfway the body of a pairing.
  const halves = [
    'GET /me HTTP/1.1\r\nHost: ',
    `POST /pair HTTP/1.1\r\nHost: ${hostname}:${port}\r\nOrigin: ${address}\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{`,
  ].map((text) => {
    const socket = connect(Number(port), hostname);
    socket.on('error', () => {});
    socket.write(text);
    return socket;
  });
  expect((await ask(address, '/me', { headers })).status).toBe(200);
  await here.ask('setRemote', { isOn: false });
  await eventually(() => expect(halves.map((socket) => socket.closed)).toEqual([true, true]));
});

test('two who answer the same question give it one answer', async () => {
  const here = await online();
  const address = await turnOn(here);
  const phone = await connected(new RemoteClient(address, (await pair(here)).headers));
  const chatId = await startChat(here, 'approval');
  await until(here, chatId, 'Asks for approval');
  const open = here.chat(chatId).items.find((one) => one.kind === 'approval')!;
  const answer = { chatId, turnId: open.turnId, itemId: open.id };
  const [mine, theirs] = await Promise.all([here.request('answerApproval', { ...answer, allowed: true }), phone.request('answerApproval', { ...answer, allowed: false })]);
  expect([mine.ok, theirs.ok].filter(Boolean)).toHaveLength(1);
  await until(here, chatId, 'Done');
  expect(here.chat(chatId).items.filter((one) => one.kind === 'approval')).toMatchObject([{ state: 'answered', allowed: mine.ok }]);
});

test('a message sent again after a break is carried out once, also after a restart of the engine', async () => {
  const here = await online();
  const address = await turnOn(here);
  const { headers } = await pair(here);
  const chatId = await startChat(here, 'Hello');
  await until(here, chatId, 'Done');
  const phone = await connected(new RemoteClient(address, headers));
  const message = { chatId, text: 'Once', messageId: 'the-one' };
  const count = (client = here) => client.chat(chatId).items.filter((one) => JSON.stringify(one).includes('"Once"')).length;
  void phone.request('sendMessage', message);
  phone.socket.close(); // The answer never arrives.
  await eventually(() => expect(count()).toBe(1));
  await until(here, chatId, 'Done');
  stop();
  await start(0, new FakeAgent());
  const back = new RemoteClient(address, headers, {}, phone);
  await eventually(() => expect(back.messages[0]?.type).toBe('welcome'));
  expect((await back.request('sendMessage', message)).ok).toBe(true);
  const window = await online();
  await window.ask('loadChat', { chatId });
  await stay();
  expect(count(window)).toBe(1);
});

describe('what the user serves with Tailscale stays, byte for byte', () => {
  const to = (port: number) => `http://127.0.0.1:${port}`;
  const theirs = {
    TCP: { 443: { HTTPS: true }, 2222: { TCPForward: '127.0.0.1:22' } },
    Web: { [`${HOST}:443`]: { Handlers: { '/': { Proxy: to(3000) }, '/docs': { Path: '/Users/x/docs' } } } },
    AllowFunnel: { [`${HOST}:443`]: true },
  };
  const begin = (serve: object) => {
    let kept: Entry[] = [];
    const played = playTailscale(folder, { serve });
    const memory = { get: () => kept, set: (entries: Entry[]) => void (kept = entries) };
    // A new one each time, as the next engine has.
    return { played, way: () => new TailscaleWay(memory, played.programs), kept: () => kept };
  };
  const bytes = (played: ReturnType<typeof playTailscale>) => JSON.stringify(played.read().serve);

  test('after on and off, and after a crash in between', async () => {
    const { played, way } = begin(theirs);
    const before = bytes(played);
    await way().open(5001);
    await way().close();
    expect(bytes(played)).toBe(before);
    await way().open(5001); // Then the engine is gone, and the next one has another port.
    await way().open(5002);
    await way().close();
    expect(bytes(played)).toBe(before);
  });

  test('signed out, what it could not take away is not forgotten', async () => {
    const { played, way, kept } = begin({});
    await way().open(5001);
    played.change({ status: { BackendState: 'NeedsLogin' } });
    await expect(way().close()).rejects.toThrow();
    expect(kept()).toHaveLength(1);
    played.change({ status: signedIn });
    await way().close();
    expect(bytes(played)).toBe('{}');
  });

  test('also after the computer got another name, which does not keep it from being turned off', async () => {
    const { played, way, kept } = begin({});
    await way().open(5001);
    played.change({ status: { ...signedIn, Self: { ...signedIn.Self, DNSName: 'renamed.example.ts.net.' }, CertDomains: ['renamed.example.ts.net'] } });
    expect(await way().open(5001)).toBe('https://renamed.example.ts.net');
    await way().close();
    const { TCP, Web } = played.read().serve;
    expect(TCP).toBeUndefined(); // So nothing leads here.
    expect(Object.keys(Web ?? {})).toEqual([`${HOST}:443`]);
    expect(kept()).toMatchObject([{ host: HOST }]); // Should that name come back, Puffin knows that it is its own.
  });
});

test('a device cannot be told apart by what Tailscale or it says, only by what it was given', async () => {
  const here = await online();
  const address = await turnOn(here);
  const one = await pair(here);
  const token = await pair(here, true);
  await here.ask('removeDevice', { deviceId: one.id });
  await here.ask('removeDevice', { deviceId: token.id });
  for (const headers of [one.headers, token.headers]) {
    expect((await ask(address, '/me', { headers })).status).toBe(401);
    expect((await ask(address, '/files/x', { headers })).status).toBe(401);
    expect((await ask(address, '/files', { method: 'POST', headers: { ...headers, 'content-type': 'application/octet-stream', 'x-file-name': 'x' }, body: 'x' })).status).toBe(401);
    expect((await ask(address, '/me', { method: 'DELETE', headers })).status).toBe(401);
  }
  // A name that ends inside a character, or has none that can be written.
  const again = await pair(here);
  for (const name of [`${'a'.repeat(999)}\u{1f600}.txt`, '\u0000\u202e', '..%2F..', 'made']) {
    const answer = await ask(address, '/files', { method: 'POST', headers: { ...again.headers, 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(name) }, body: 'x' });
    const file = (answer.json as unknown as { value: { file: { id: string; name: string } } }).value.file;
    expect(file.name).not.toMatch(/[/\\]/);
    expect((await ask(address, `/files/${file.id}`, { headers: again.headers })).status).toBe(200);
  }
  expect((await ask(address, `/files/${encodeURIComponent(join('..', 'puffin.db'))}`, { headers: again.headers })).status).toBe(404);
});

test('a code never becomes a token, nor a token a code', async () => {
  const here = await online();
  const address = await turnOn(here);
  const { code } = await here.ask('startPairing', {});
  expect((await ask(address, '/me', { headers: { authorization: `Bearer ${code.padEnd(20, 'x')}` } })).status).toBe(401);
  const answer = await pairWith(address, { code, name: 'App', kind: 'app', wantsToken: true });
  const { token } = (answer.json as unknown as { value: Paired }).value;
  expect(codeOf((await pairWith(address, { code: token!, name: 'Other', kind: 'app' })).json)).toBe('wrong-code');
});
