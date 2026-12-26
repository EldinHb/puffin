import { createServer, request, type IncomingMessage } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { afterEach, expect, test } from 'vitest';
import { reachOfName, shownAddress, typedAddress } from '../src/app/browser/addresses.ts';
import { reachOfAddress } from '../src/system/reach.ts';
import { Door, type LookUp } from '../src/app/browser/door.ts';
import type { Reach } from '../src/protocol/index.ts';
import { serve } from './browser-servers.ts';

const closing: (() => void)[] = [];
afterEach(() => closing.splice(0).forEach((close) => close()));

/** A door that finds names here, and somebody who asks it as a browser does. */
async function atDoor(names: Record<string, Reach> = {}, upstream: string | null = null) {
  const looked: string[] = [];
  const lookUp: LookUp = (host) => {
    looked.push(host);
    return names[host] ? Promise.resolve([{ address: '127.0.0.1', reach: names[host] }]) : Promise.reject(new Error('ENOTFOUND'));
  };
  const door = new Door(() => Promise.resolve(upstream), lookUp, 100);
  await door.listen();
  const server = await serve();
  for (const [name, reach] of Object.entries(names)) if (reach === 'internet') door.admit(new URL(`http://${name}:${server.port}/`), reach);
  closing.push(() => door.close(), () => server.close());
  const key = (password = door.password) => ({ 'proxy-authorization': `Basic ${Buffer.from(`${door.user}:${password}`).toString('base64')}` });
  const get = (address: string, headers: Record<string, string> = key(), method = 'GET') =>
    new Promise<{ code: number; body: string; headers: IncomingMessage['headers'] }>((resolve, reject) => {
      const asked = request({ host: '127.0.0.1', port: door.port, path: address, method, headers: { host: new URL(address).host, ...headers } }, (incoming) => {
        let body = '';
        incoming.on('data', (text) => (body += text)).on('end', () => resolve({ code: incoming.statusCode!, body, headers: incoming.headers }));
      });
      asked.on('error', reject).end(method === 'POST' ? 'words' : undefined);
    });
  const tunnel = (target: string, headers = key()) =>
    new Promise<number>((resolve, reject) => {
      request({ host: '127.0.0.1', port: door.port, method: 'CONNECT', path: target, headers })
        .on('connect', ({ statusCode }, socket) => (socket.destroy(), resolve(statusCode!)))
        .on('response', ({ statusCode }) => resolve(statusCode!)).on('error', reject).end();
    });
  return { door, server, get, tunnel, key, names, looked };
}

test('an address is judged by where it really is, however it is written', () => {
  const all: Record<Reach, string[]> = {
    computer: ['127.0.0.1', '127.9.9.9', '0.0.0.0', '::1', '::', '::ffff:127.0.0.1', '::ffff:7f00:1', '64:ff9b::7f00:1', '2002:7f00:1::', '::127.0.0.1'],
    network: ['10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '224.0.0.1', '255.255.255.255', 'fe80::abcd', 'fd00::1', 'fd00:ec2::254', 'ff02::1', '::ffff:10.0.0.1', '64:ff9b::a9fe:a9fe', '64:ff9b:1::808:808'],
    internet: ['93.184.216.34', '172.32.0.1', '100.128.0.1', '2606:2800:220:1::1', '::ffff:93.184.216.34'],
  };
  for (const [reach, addresses] of Object.entries(all)) for (const address of addresses) expect([address, reachOfAddress(address)]).toEqual([address, reach]);
  expect(['localhost', 'app.localhost', 'printer', 'nas.local', 'api.corp.internal', 'example.com', 'local.example.com'].map(reachOfName)).toEqual(['computer', 'computer', 'network', 'network', 'network', 'internet', 'internet']);
});

test('what the user types becomes a web page, or a reason', () => {
  const all = { 'localhost:3000': 'http://localhost:3000/', 'example.com/a?b': 'https://example.com/a?b', '192.168.1.1': 'http://192.168.1.1/', '[::1]:80': 'http://[::1]/', ' http://example.com ': 'http://example.com/', '2130706433:80': 'http://127.0.0.1/' };
  for (const [typed, address] of Object.entries(all)) expect(typedAddress(typed)).toBe(address);
  for (const typed of ['file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,x', 'view-source:http://x.nl', 'chrome://settings', 'about:blank']) expect(() => typedAddress(typed)).toThrow('only opens web pages');
  for (const typed of ['', 'how to garden', 'http://']) expect(() => typedAddress(typed)).toThrow('not an address');
  expect(shownAddress('https://me:secret@example.com/a')).toBe('https://example.com/a');
  expect(shownAddress('data:text/html,x')).toBe('');
});

test('nobody passes without its password', async () => {
  const { get, tunnel, key, server, door } = await atDoor({ 'outside.test': 'internet' });
  for (const headers of [{}, key('wrong'), key(door.password.slice(1))]) {
    expect((await get(`http://outside.test:${server.port}/`, headers)).code).toBe(407);
    expect(await tunnel(`outside.test:${server.port}`, headers as never)).toBe(407);
  }
  expect(server.came).toEqual([]);
  expect(await get(`http://outside.test:${server.port}/`)).toMatchObject({ code: 200, body: 'hello' });
});

test('nothing near is reached unless somebody near asked for exactly that port', async () => {
  const { door, get, tunnel, server, looked } = await atDoor({ 'inside.test': 'network' });
  const near = ['localhost', '127.0.0.1', '[::1]', 'inside.test'].map((host) => `${host}:${server.port}`);
  for (const isAsked of [false, true])
    for (const host of near) {
      if (isAsked) door.admit(new URL(`http://${host}/`), 'internet'); // By a page from there.
      expect(await get(`http://${host}/`)).toMatchObject({ code: 403, body: '' });
      expect(await tunnel(host)).toBe(403);
    }
  expect(server.came).toEqual([]);
  expect(door.faultOf(new URL(`http://${near[0]}/`))).toContain('on this computer');

  door.admit(new URL(`http://${near[0]}/`), 'computer');
  expect((await get(`http://${near[0]}/x`)).code).toBe(200);
  expect(await tunnel(near[0]!)).toBe(200);
  expect((await get(`http://${near[1]}/`)).code).toBe(403);
  expect((await get('http://localhost:1/')).code).toBe(403);

  // A page can have the browser connect to a name without a request that anybody judged. Then not even the name goes out.
  looked.length = 0;
  expect(await tunnel('secret.outside.test:443')).toBe(403);
  expect((await get('http://secret.outside.test/')).code).toBe(403);
  expect(looked).toEqual([]);
  // The browser can be early with one that is allowed.
  const early = tunnel(`app.localhost:${server.port}`);
  setTimeout(() => door.admit(new URL(`http://app.localhost:${server.port}/`), 'computer'), 30);
  expect(await early).toBe(200);
});

test('a name that moves to this computer is not followed there, and its page does not come nearer', async () => {
  const { door, get, tunnel, server, names, looked } = await atDoor({ 'moves.test': 'internet' });
  const url = new URL(`http://moves.test:${server.port}/`);
  door.admit(url, await door.reachOf('moves.test'));
  expect((await get(url.href)).code).toBe(200);
  names['moves.test'] = 'computer';
  expect((await get(url.href)).code).toBe(200); // Still the address that was judged.
  expect(looked).toEqual(['moves.test']);

  const now = Date.now;
  try {
    Date.now = () => now() + 31_000;
    const before = server.came.length;
    expect((await get(url.href)).code).toBe(403); // Also over a connection that was open.
    expect(await tunnel(url.host)).toBe(403);
    expect(server.came).toHaveLength(before);
    expect(await door.reachOf('moves.test')).toBe('computer');
    expect(await door.originOf('moves.test')).toBe('internet');
  } finally {
    Date.now = now;
  }
});

test('it passes on what comes, without what is between the browser and itself', async () => {
  const { get, server, door, key } = await atDoor({ 'outside.test': 'internet' });
  const at = (path: string) => `http://outside.test:${server.port}${path}`;
  const sent = JSON.parse((await get(at('/headers'), { ...key(), 'x-mine': '1', connection: 'x-hop', 'x-hop': '1' })).body) as Record<string, string>;
  expect(sent).toMatchObject({ host: `outside.test:${server.port}`, 'x-mine': '1' });
  expect(Object.keys(sent)).not.toContain('proxy-authorization');
  expect(Object.keys(sent)).not.toContain('x-hop');
  expect((await get(at('/cookie'))).headers['set-cookie']).toHaveLength(2);
  expect((await get(at('/post'), key(), 'POST')).body).toBe('hello');
  // An answer that would make the browser give the password of the door to somebody else.
  expect((await get(at('/proxy'))).code).toBe(502);
  door.admit(new URL('http://nowhere.test/'), 'internet');
  expect((await get('http://nowhere.test/')).code).toBe(502);
  expect(door.faultOf(new URL('http://nowhere.test/'))).toBe('Puffin cannot find nowhere.test.');
});

test('behind the proxy of a company it goes through that, and never for what is near', async () => {
  const asked: string[] = [];
  const proxy = createServer((incoming, outgoing) => (asked.push(`${incoming.method} ${incoming.url}`), outgoing.end('by the proxy')));
  proxy.on('connect', (incoming, socket) => {
    asked.push(`CONNECT ${incoming.url}`);
    socket.end(incoming.url!.startsWith('no.') ? 'HTTP/1.1 403 No\r\n\r\n' : 'HTTP/1.1 200 OK\r\n\r\n');
  });
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  closing.push(() => proxy.close());
  const { get, tunnel, door, server } = await atDoor({}, `127.0.0.1:${(proxy.address() as AddressInfo).port}`);
  for (const one of ['http://example.com', 'https://example.com', 'https://no.example.com', 'http://printer']) door.admit(new URL(one), 'internet');
  expect((await get('http://example.com/a?b')).body).toBe('by the proxy');
  expect(await tunnel('example.com:443')).toBe(200);
  expect(await tunnel('no.example.com:443')).toBe(502);
  door.admit(new URL(`http://localhost:${server.port}`), 'computer');
  expect((await get(`http://localhost:${server.port}/`)).body).toBe('hello');
  expect((await get('http://printer/')).code).toBe(403);
  expect(asked).toEqual(['GET http://example.com/a?b', 'CONNECT example.com:443', 'CONNECT no.example.com:443']);
});

test('nonsense ends only itself', async () => {
  const { door, get, server } = await atDoor({ 'outside.test': 'internet' });
  for (const text of ['GET / HTTP/1.1\r\nHost: x\r\n\r\n', 'CONNECT : HTTP/1.1\r\n\r\n', '\x16\x03\x01', 'GET http://[ HTTP/1.1\r\n\r\n'])
    await new Promise<void>((resolve) => {
      const socket = connect(door.port, '127.0.0.1');
      socket.on('error', () => {}).on('close', () => resolve()).on('data', () => socket.destroy()).setTimeout(500, () => socket.destroy()).write(text);
    });
  expect((await get(`http://outside.test:${server.port}/`)).code).toBe(200);
});
