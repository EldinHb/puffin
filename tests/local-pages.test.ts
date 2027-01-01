import { createHash, randomBytes } from 'node:crypto';
import { createServer, request as httpRequest, type IncomingHttpHeaders, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import { LOCAL } from '../src/engine/remote/local-page.ts';
import { TailscaleWay } from '../src/engine/remote/tailscale.ts';
import { FakeAgent } from '../src/engine/agents/fake.ts';
import type { Method, Reply } from '../src/protocol/index.ts';
import { eventually, folder, online, quit, start, stop, TestClient } from './engine-client.ts';
import { HOST, playTailscale } from './played-tailscale.ts';
import { ask, connected, pair, RemoteClient, turnOn, type Device } from './remote-client.ts';

// A server on localhost of this computer, as a page in the browser of a device: through the engine, with a real small
// server of HTTP and WebSockets behind it. Tailscale is played, and the address of a port is then that of its proxy here.

/** What reached the server. */
let seen: { method: string; url: string; headers: IncomingHttpHeaders; body: string }[];
let port: number;
let serve: (request: IncomingMessage, response: ServerResponse, body: string) => void;
let sockets: { headers: IncomingHttpHeaders; url: string; closed: boolean }[];
const servers: Server[] = [];
const lasts = { ...LOCAL };

/** A dev server as Vite and others are: on "localhost", which is IPv6 first. */
async function devServer(host = 'localhost'): Promise<{ server: Server; port: number }> {
  const server = createServer((request, response) => {
    const pieces: Buffer[] = [];
    request.on('data', (piece: Buffer) => pieces.push(piece));
    request.on('end', () => {
      const body = Buffer.concat(pieces).toString();
      seen.push({ method: request.method!, url: request.url!, headers: request.headers, body });
      serve(request, response, body);
    });
  });
  const ws = new WebSocketServer({ server });
  ws.on('headers', (headers) => headers.push('set-cookie: __Host-puffin-stolen=1', 'set-cookie: hmr=1'));
  ws.on('connection', (socket, request) => {
    const one = { headers: request.headers, url: request.url!, closed: false };
    sockets.push(one);
    socket.on('message', (data, isBinary) => socket.send(data, { binary: isBinary }));
    socket.on('close', () => (one.closed = true));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, host, resolve));
  return { server, port: (server.address() as AddressInfo).port };
}

let here: TestClient;
let address: string;
let device: Device;
let phone: RemoteClient;

beforeEach(async () => {
  seen = [];
  sockets = [];
  serve = (_, response) => response.writeHead(200, { 'content-type': 'text/plain' }).end('from the dev server');
  ({ port } = await devServer());
  await begin();
});
afterEach(() => {
  Object.assign(LOCAL, lasts);
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
});

async function begin() {
  here = await online();
  address = await turnOn(here);
  device = await pair(here);
  phone = await connected(new RemoteClient(address, device.headers));
}

const codeOf = (reply: Reply<Method>) => (reply.ok ? 'ok' : reply.problem.code);
async function openLocal(at = port, path = '/', by = phone): Promise<string> {
  const reply = await by.request('openLocal', { port: at, path });
  if (!reply.ok) throw new Error(`${reply.problem.code}: ${reply.problem.message}`);
  return reply.value.address;
}
const originOf = (url: string) => new URL(url).origin;
const pathOf = (url: string) => url.slice(originOf(url).length);

/** Opens the address as the browser of the device does, and gives what that browser then sends. `from` is what Tailscale adds to all that comes from it. */
async function visit(url: string, from: Record<string, string> = {}) {
  const answer = await ask(originOf(url), pathOf(url), { headers: from });
  expect(answer.status).toBe(303);
  const cookie = answer.headers['set-cookie']![0]!.split(';')[0]!;
  return { origin: originOf(url), cookie, headers: { cookie }, location: answer.headers.location!, set: answer.headers['set-cookie']![0]! };
}
const signedIn = async (at = port, path = '/', from: Record<string, string> = {}) => visit(await openLocal(at, path), from);

/** Whether anything still listens there. */
const isHeard = (origin: string) => ask(origin, '/').then(() => true, () => false);

function socketTo(origin: string, headers: Record<string, string>, path = '/hmr') {
  const socket = new WebSocket(`${origin.replace(/^http/, 'ws')}${path}`, { headers: { origin, ...headers } });
  const state = { socket, isOpen: false, isClosed: false, status: 0, said: [] as string[], setCookie: [] as string[] };
  socket.on('upgrade', (response) => (state.setCookie = response.headers['set-cookie'] ?? []));
  socket.on('open', () => (state.isOpen = true));
  socket.on('message', (data) => state.said.push((data as Buffer).toString()));
  socket.on('unexpected-response', (_, response) => {
    state.status = response.statusCode!;
    socket.terminate();
  });
  socket.on('error', () => {});
  socket.on('close', () => (state.isClosed = true));
  return state;
}

describe('signing in', () => {
  test('the address has a ticket, which becomes a cookie of that port, and the server sees neither', async () => {
    const url = await openLocal(port, '/app/page?x=1&y=a%20b#part');
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/app\/page\?x=1&y=a%20b&puffin-ticket=[\w-]{43}#part$/);
    expect(originOf(url)).not.toBe(originOf(address));
    const { set, location, headers } = await visit(url.replace('#part', ''));
    expect(set).toMatch(new RegExp(`^__Host-puffin-[0-9a-f]{8}-local-${port}=[\\w-]{43}; Path=/; Max-Age=\\d+; HttpOnly; Secure; SameSite=Lax$`));
    expect(location).toBe(`${originOf(url)}/app/page?x=1&y=a%20b`);
    expect(seen).toEqual([]);
    const page = await ask(originOf(url), '/app/page?x=1&y=a%20b', { headers });
    expect([page.status, page.body.toString()]).toEqual([200, 'from the dev server']);
    expect(seen).toMatchObject([{ url: '/app/page?x=1&y=a%20b', headers: { host: `localhost:${port}` } }]);
    expect(seen[0]!.headers.cookie).toBeUndefined();
  });

  test('without a ticket or cookie a short page says to open it from Puffin, and nothing reaches the server', async () => {
    const url = await openLocal();
    const origin = originOf(url);
    for (const headers of [{}, { cookie: '__Host-puffin-00000000-local-1=x' }, device.headers]) {
      const answer = await ask(origin, '/', { headers: { ...headers, origin } });
      expect(answer.status).toBe(401);
      expect(answer.body.toString()).toContain('Open it from Puffin');
      expect(answer.headers['content-security-policy']).toContain("default-src 'none'");
    }
    expect((await ask(origin, '/?puffin-ticket=nothing')).status).toBe(401);
    expect((await ask(origin, '/', { method: 'HEAD' })).status).toBe(401);
    expect(socketTo(origin, {}).status).toBe(0);
    const socket = socketTo(origin, {});
    await eventually(() => expect(socket.status).toBe(401));
    expect([seen, sockets]).toEqual([[], []]);
  });

  test('a ticket counts once, and for a minute, and only when a browser goes there', async () => {
    const url = await openLocal();
    const origin = originOf(url);
    expect((await ask(origin, pathOf(url), { method: 'HEAD' })).status).toBe(401);
    const { headers } = await visit(url);
    expect((await ask(origin, pathOf(url))).status).toBe(401);
    // Loaded again with it in the address, with the cookie: it goes on, and gets no second one.
    const again = await ask(origin, pathOf(url), { headers });
    expect([again.status, again.headers.location, again.headers['set-cookie']]).toEqual([303, `${origin}/`, undefined]);
    LOCAL.ticket = 0;
    expect((await ask(origin, pathOf(await openLocal()))).status).toBe(401);
    expect(seen).toEqual([]);
  });

  test('the cookie counts only from where its ticket came from, which Tailscale says, and not at whatever else has this name', async () => {
    const signIn = async (from: Record<string, string>) => {
      const url = await openLocal();
      const answer = await ask(originOf(url), pathOf(url), { headers: from });
      const cookie = answer.headers['set-cookie']![0]!.split(';')[0]!;
      return { origin: originOf(url), cookie, status: async (more: Record<string, string>) => (await ask(originOf(url), '/', { headers: { cookie, ...more } })).status };
    };
    const mine = { 'tailscale-user-login': 'me@example.com', 'x-forwarded-for': '100.64.0.1' };
    const phone = await signIn(mine);
    // A device has an IPv4 and an IPv6 address, and takes either.
    expect([await phone.status(mine), await phone.status({ ...mine, 'x-forwarded-for': 'fd7a:115c:a1e0::1' })]).toEqual([200, 200]);
    for (const other of [{ ...mine, 'tailscale-user-login': 'colleague@example.com' }, { 'x-forwarded-for': '100.64.0.1' }, {}] as Record<string, string>[]) expect([other, await phone.status(other)]).toEqual([other, 401]);
    const socket = socketTo(phone.origin, { cookie: phone.cookie, 'tailscale-user-login': 'colleague@example.com' });
    await eventually(() => expect(socket.status).toBe(401));
    // A device of no account, as a server with a tag, is known by its address.
    const tagged = await signIn({ 'x-forwarded-for': '100.64.0.9' });
    expect([await tagged.status({ 'x-forwarded-for': '100.64.0.9' }), await tagged.status({ 'x-forwarded-for': '100.64.0.2' }), await tagged.status(mine)]).toEqual([200, 401, 401]);
    expect(seen).toHaveLength(3);
    expect(sockets).toEqual([]);
  });

  test('a removed device is gone at once: its cookie, its ticket and what it has open', async () => {
    serve = (_, response) => void response.writeHead(200, { 'content-type': 'text/event-stream' }).write('data: 1\n\n');
    const { origin, headers } = await signedIn();
    const other = await pair(here);
    const second = await connected(new RemoteClient(address, other.headers));
    const theirs = await visit(await openLocal(port, '/', second));
    const socket = socketTo(origin, headers);
    const kept = socketTo(theirs.origin, theirs.headers);
    let isOver = false;
    const stream = httpRequest(`${origin}/events`, { headers }, (response) => response.resume().on('close', () => (isOver = true)));
    stream.on('error', () => (isOver = true));
    stream.end();
    await eventually(() => expect([socket.isOpen, kept.isOpen, seen.length]).toEqual([true, true, 1]));
    const unused = await openLocal();
    await here.ask('removeDevice', { deviceId: device.id });
    await eventually(() => expect([socket.isClosed, isOver, sockets.filter((one) => one.closed).length]).toEqual([true, true, 1]));
    expect((await ask(origin, '/', { headers })).status).toBe(401);
    expect((await ask(origin, pathOf(unused))).status).toBe(401);
    // Of the other device all goes on.
    expect(kept.isClosed).toBe(false);
    serve = (_, response) => response.end('still');
    expect((await ask(origin, '/', { headers: theirs.headers })).status).toBe(200);
  });
});

describe('what passes', () => {
  test('a ticket or cookie of one port is nothing at another', async () => {
    const other = await devServer();
    const first = await signedIn();
    const unused = await openLocal();
    const second = originOf(await openLocal(other.port));
    const stolen = first.cookie.replace(`-local-${port}=`, `-local-${other.port}=`);
    for (const cookie of [first.cookie, stolen]) expect((await ask(second, '/', { headers: { cookie } })).status).toBe(401);
    expect((await ask(second, pathOf(unused))).status).toBe(401);
    expect(seen).toEqual([]);
  });

  test('what the device sends or hears ends at the server when the device is removed or goes away', async () => {
    const over: string[] = [];
    const slow = createServer((request, response) => {
      request.on('data', () => over.includes(`began ${request.url}`) || over.push(`began ${request.url}`));
      request.on('aborted', () => over.push(`aborted ${request.url}`));
      if (request.method === 'GET') {
        response.writeHead(200, { 'content-type': 'text/event-stream' }).write('data: 1\n\n');
        response.on('close', () => over.push(`closed ${request.url}`));
      }
    });
    servers.push(slow);
    await new Promise<void>((resolve) => slow.listen(0, 'localhost', resolve));
    const { origin, headers } = await signedIn((slow.address() as AddressInfo).port);
    // The browser of the device goes away while it hears a stream, as a tab that is closed or a phone that sleeps.
    const stream = httpRequest(`${origin}/events`, { headers }, (response) => response.once('data', () => stream.destroy()).on('error', () => {}));
    stream.on('error', () => {});
    stream.end();
    await eventually(() => expect(over).toEqual(['closed /events']));
    // And the device is removed while it sends a file.
    let isOver = false;
    const upload = httpRequest(`${origin}/upload`, { method: 'POST', headers: { ...headers, origin, 'content-length': '1000000' } });
    upload.on('error', () => (isOver = true));
    upload.on('close', () => (isOver = true));
    upload.write('the first of it');
    await eventually(() => expect(over).toContain('began /upload'));
    await here.ask('removeDevice', { deviceId: device.id });
    await eventually(() => expect([isOver, over.includes('aborted /upload')]).toEqual([true, true]));
  });

  test('a server that stops in the middle of an answer does not pass for a whole one, and one that is back is at the same address', async () => {
    serve = (_, response) => {
      response.writeHead(200, { 'content-length': '100' }).write('only a part', () => response.destroy());
    };
    const { origin, headers } = await signedIn();
    await expect(ask(origin, '/', { headers })).rejects.toThrow();
    const dev = servers[0]!;
    dev.closeAllConnections();
    await new Promise((resolve) => dev.close(resolve));
    expect((await ask(origin, '/', { headers })).status).toBe(502);
    await new Promise<void>((resolve) => dev.listen(port, 'localhost', resolve));
    serve = (_, response) => response.end('back');
    expect((await ask(origin, '/', { headers })).body.toString()).toBe('back');
  });

  test('a large file goes whole, in both directions', async () => {
    const large = randomBytes(40_000_000);
    const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
    let got = '';
    const files = createServer((request, response) => {
      const sum = createHash('sha256');
      request.on('data', (piece: Buffer) => sum.update(piece));
      request.on('end', () => {
        got = sum.digest('hex');
        response.writeHead(200, { 'content-length': large.length }).end(large);
      });
    });
    servers.push(files);
    await new Promise<void>((resolve) => files.listen(0, 'localhost', resolve));
    const { origin, headers } = await signedIn((files.address() as AddressInfo).port);
    const answer = await ask(origin, '/', { method: 'POST', headers: { ...headers, origin, 'content-length': String(large.length) }, body: large });
    expect([got, answer.body.length, hash(answer.body)]).toEqual([hash(large), large.length, hash(large)]);
  });

  test('the server hears it as from this computer, without anything of Puffin', async () => {
    const { origin, cookie } = await signedIn(port, '/', { 'tailscale-user-login': 'someone@example.com' });
    await ask(origin, '/api?q=1&puffin-ticket=leftover', {
      method: 'POST',
      body: 'hello',
      headers: {
        cookie: `a=1; __Host-puffin-0123abcd=secret; ${cookie}; __HOST-PUFFIN-x=2; =__Host-puffin-y; b=2`,
        origin, referer: `${origin}/from?x=1`, 'content-type': 'text/plain',
        'tailscale-user-login': 'someone@example.com', 'tailscale-user-name': 'Someone', 'x-forwarded-host': HOST, 'x-forwarded-for': '100.1.2.3', forwarded: 'for=1',
        connection: 'keep-alive, x-named', 'x-named': 'only for one hop', 'keep-alive': 'timeout=5', te: 'trailers', 'proxy-authorization': 'Basic x', 'x-own': 'stays',
      },
    });
    expect(seen).toMatchObject([{ method: 'POST', url: '/api?q=1', body: 'hello' }]);
    const { headers } = seen[0]!;
    expect(headers).toMatchObject({ host: `localhost:${port}`, origin: `http://localhost:${port}`, referer: `http://localhost:${port}/from?x=1`, cookie: 'a=1; b=2', 'x-own': 'stays', 'content-length': '5', connection: 'close' });
    for (const name of ['tailscale-user-login', 'tailscale-user-name', 'x-forwarded-host', 'x-forwarded-for', 'forwarded', 'x-named', 'keep-alive', 'te', 'proxy-authorization']) expect(headers).not.toHaveProperty(name);
  });

  test('what the server answers cannot take Puffin from the device, and its own address becomes that of the device', async () => {
    serve = (request, response) => {
      response.writeHead(request.url === '/go' ? 302 : 200, [
        ['set-cookie', '__Host-puffin-0123abcd=; Max-Age=0; Path=/; Secure'], ['set-cookie', '  __host-PUFFIN-x=1'], ['set-cookie', '=__Host-puffin-y=1'], ['set-cookie', `session=1; Domain=localhost; Path=/`], ['set-cookie', 'theme=dark'],
        ['clear-site-data', '"cookies"'], ['strict-transport-security', 'max-age=1000'], ['alt-svc', 'h3=":9"'], ['x-own', 'stays'],
        ...(request.url === '/go' ? [['location', request.headers['x-to'] as string]] : []),
      ] as unknown as string[]);
      response.end('ok');
    };
    const { origin, headers } = await signedIn();
    const answer = await ask(origin, '/', { headers });
    expect(answer.headers['set-cookie']).toEqual(['session=1; Path=/', 'theme=dark']);
    expect(answer.headers['x-own']).toBe('stays');
    for (const name of ['clear-site-data', 'strict-transport-security', 'alt-svc']) expect(answer.headers).not.toHaveProperty(name);
    const to = async (location: string) => (await ask(origin, '/go', { headers: { ...headers, 'x-to': location } })).headers.location;
    expect(await to(`http://localhost:${port}/next?a=1#b`)).toBe(`${origin}/next?a=1#b`);
    expect(await to(`http://127.0.0.1:${port}`)).toBe(origin);
    expect(await to(`//localhost:${port}/x`)).toBe(`${origin}/x`);
    for (const other of ['/relative', 'http://localhost:1/x', `http://localhost:${port}0/x`, `http://localhost:${port}@evil.example/`, `http://localhost.evil.example:${port}/`, 'https://example.com/']) expect(await to(other)).toBe(other);
  });

  test('another page, another name and the internet get nothing, and the server hears none of it', async () => {
    const { origin, cookie } = await signedIn();
    const status = async (more: Record<string, string>, method = 'GET') => (await ask(origin, '/', { method, headers: { cookie, ...more } })).status;
    expect(await status({ host: `localhost:${new URL(origin).port}` })).toBe(421);
    expect(await status({ host: 'evil.example' })).toBe(421);
    expect(await status({ 'tailscale-funnel-request': '?1' })).toBe(403);
    expect(await status({ origin: 'https://evil.example' }, 'POST')).toBe(403);
    expect(await status({ origin: originOf(address) }, 'POST')).toBe(403);
    expect(await status({ origin: 'null' }, 'POST')).toBe(403);
    // Another port of this computer is the same site, and its pictures and requests carry the cookie.
    expect(await status({ 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'no-cors' })).toBe(403);
    expect(await status({ 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'cors' })).toBe(403);
    expect(seen).toEqual([]);
    // Who goes there from elsewhere is the user.
    expect(await status({ 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'navigate' })).toBe(200);
    expect(await status({ origin: 'null', 'sec-fetch-site': 'same-origin' }, 'POST')).toBe(200);
    for (const [more, expected] of [[{ origin: 'https://evil.example' }, 403], [{ origin: '' }, 403], [{ host: 'evil.example' }, 421]] as const) {
      const socket = socketTo(origin, { cookie, ...more });
      await eventually(() => expect(socket.status).toBe(expected));
    }
    expect(sockets).toEqual([]);
  });

  test('every method, and what is sent and answered goes as it comes', async () => {
    let got = '';
    let answer: ServerResponse | undefined;
    const streaming = createServer((request, response) => {
      answer = response;
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.flushHeaders();
      request.on('data', (piece: Buffer) => (got += piece.toString()));
    });
    servers.push(streaming);
    await new Promise<void>((resolve) => streaming.listen(0, 'localhost', resolve));
    const at = (streaming.address() as AddressInfo).port;
    const { origin, headers } = await signedIn(at);
    let heard = '';
    let isEnded = false;
    const sent = httpRequest(`${origin}/`, { method: 'PUT', headers: { ...headers, origin, 'transfer-encoding': 'chunked' } }, (response) => {
      response.on('data', (piece: Buffer) => (heard += piece.toString())).on('end', () => (isEnded = true));
    });
    sent.write('first ');
    await eventually(() => expect(got).toBe('first '));
    answer!.write('data: one\n\n');
    await eventually(() => expect(heard).toBe('data: one\n\n'));
    sent.end('last');
    await eventually(() => expect(got).toBe('first last'));
    expect(isEnded).toBe(false);
    answer!.end('data: two\n\n');
    await eventually(() => expect([heard, isEnded]).toEqual(['data: one\n\ndata: two\n\n', true]));
    for (const method of ['DELETE', 'PATCH', 'OPTIONS', 'PROPFIND']) {
      const other = await signedIn();
      await ask(other.origin, '/', { method, headers: { ...other.headers, origin: other.origin } });
      expect(seen.at(-1)!.method).toBe(method);
    }
  });

  test('a request that two could read in two ways is refused', async () => {
    const { origin, cookie } = await signedIn();
    const raw = (lines: string[]) =>
      new Promise<string>((resolve) => {
        const socket = connect(Number(new URL(origin).port), '127.0.0.1', () => socket.write([`POST / HTTP/1.1`, `host: ${new URL(origin).host}`, `cookie: ${cookie}`, ...lines].join('\r\n')));
        let said = '';
        socket.on('data', (piece: Buffer) => (said += piece.toString())).on('close', () => resolve(said)).on('error', () => {});
        setTimeout(() => socket.end(), 300);
      });
    // The line is cut without a word.
    expect(await raw(['content-length: 4', 'transfer-encoding: chunked', '', '0\r\n\r\n'])).toBe('');
    expect(await raw(['content-length: 4', 'content-length: 5', '', 'abcde'])).toBe('');
    expect(await raw(['transfer-encoding: gzip, chunked', '', '0\r\n\r\n'])).toMatch(/^HTTP\/1\.1 501/);
    expect(seen).toEqual([]);
  });

  test('WebSockets go both ways, as hot reload needs', async () => {
    const { origin, cookie } = await signedIn(port, '/', { 'tailscale-user-login': 'x' });
    const socket = socketTo(origin, { cookie: `${cookie}; __Host-puffin-0123abcd=secret; a=1`, 'tailscale-user-login': 'x' }, '/hmr?token=1');
    await eventually(() => expect(socket.isOpen).toBe(true));
    socket.socket.send('reload?');
    await eventually(() => expect(socket.said).toEqual(['reload?']));
    const large = 'x'.repeat(3_000_000);
    socket.socket.send(large);
    await eventually(() => expect(socket.said[1]).toBe(large));
    expect(sockets).toMatchObject([{ url: '/hmr?token=1', headers: { host: `localhost:${port}`, origin: `http://localhost:${port}`, cookie: 'a=1' } }]);
    expect(sockets[0]!.headers).not.toHaveProperty('tailscale-user-login');
    expect(socket.setCookie).toEqual(['hmr=1']);
    socket.socket.close();
    await eventually(() => expect(sockets[0]!.closed).toBe(true));
  });

  test('a server on 127.0.0.1 alone is found too, and when nothing answers a page says so', async () => {
    const other = await devServer('127.0.0.1');
    const { origin, headers } = await signedIn(other.port);
    expect((await ask(origin, '/', { headers })).status).toBe(200);
    other.server.closeAllConnections();
    await new Promise((resolve) => other.server.close(resolve));
    const answer = await ask(origin, '/', { headers });
    expect(answer.status).toBe(502);
    expect(answer.body.toString()).toContain(`Nothing on your computer answers on port ${other.port}`);
    const socket = socketTo(origin, headers);
    await eventually(() => expect(socket.status).toBe(502));
    expect(codeOf(await phone.request('openLocal', { port: other.port, path: '/' }))).toBe('not-found');
  });
});

describe('a server that takes a request and says nothing', () => {
  /** One that reads no body and answers no upgrade, but for a stream of events. */
  const silent = async () => {
    const streams: ServerResponse[] = [];
    const server = createServer((request, response) => {
      if (request.url !== '/stream') return;
      response.writeHead(200, { 'content-type': 'text/event-stream' }).write('a');
      streams.push(response);
    });
    server.on('upgrade', (_, socket) => socket.on('error', () => {}));
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, 'localhost', resolve));
    return { ...(await signedIn((server.address() as AddressInfo).port)), streams };
  };
  const pause = (time: number) => new Promise((resolve) => setTimeout(resolve, time));

  test('gets a page about it, also for a WebSocket and for what is sent to it', async () => {
    const { origin, headers } = await silent();
    LOCAL.answer = 300;
    const answer = await ask(origin, '/', { headers });
    expect([answer.status, answer.body.toString()]).toEqual([504, expect.stringContaining('did not answer')]);
    const socket = socketTo(origin, headers);
    await eventually(() => expect(socket.status).toBe(504));
    // More than fits on the way, to one that does not read it.
    let status = 0;
    const sent = httpRequest(`${origin}/upload`, { method: 'POST', headers: { ...headers, origin } }, (response) => {
      status = response.statusCode!;
      response.resume();
    });
    sent.on('error', () => {});
    sent.end(Buffer.alloc(50_000_000));
    await eventually(() => expect(status).toBe(504));
  });

  test('but what has begun stays as long as it likes, and what is still being sent is not cut', async () => {
    const { origin, headers, streams } = await silent();
    const socketPage = await signedIn();
    LOCAL.answer = 1000;
    let heard = '';
    let isEnded = false;
    httpRequest(`${origin}/stream`, { headers }, (response) => response.on('data', (piece: Buffer) => (heard += piece.toString())).on('end', () => (isEnded = true))).end();
    const socket = socketTo(socketPage.origin, socketPage.headers);
    await eventually(() => expect([heard, socket.isOpen]).toEqual(['a', true]));
    // A body that takes longer than that to arrive, in pieces.
    serve = (_, response, body) => response.end(body);
    let said = '';
    const slow = httpRequest(`${socketPage.origin}/slow`, { method: 'POST', headers: { ...socketPage.headers, origin: socketPage.origin } }, (response) => response.on('data', (piece: Buffer) => (said += piece.toString())));
    for (let count = 0; count < 7; count++) {
      slow.write('.');
      await pause(200);
    }
    slow.end();
    await eventually(() => expect(said).toBe('.......'));
    streams[0]!.end('b');
    await eventually(() => expect([heard, isEnded]).toEqual(['ab', true]));
    socket.socket.send('still there?');
    await eventually(() => expect(socket.said).toEqual(['still there?']));
  });
});

describe('which ports, and for how long', () => {
  test('never one of Puffin itself, no other computer, and only for a device', async () => {
    const url = await openLocal();
    const refused = async (at: number, path = '/') => codeOf(await phone.request('openLocal', { port: at, path }));
    expect(await refused(Number(new URL(address).port))).toBe('invalid');
    expect(await refused(Number(new URL(url).port))).toBe('invalid');
    for (const path of ['//evil.example/', '/\\evil.example', 'http://evil.example/', 'page', '']) expect(await refused(port, path)).toBe('invalid');
    expect(await refused(0)).toBe('invalid');
    expect(codeOf(await here.request('openLocal', { port, path: '/' }))).toBe('invalid');
    expect(here.state.remote.localPorts).toEqual([port]);
  });

  test('eight at most, and two that ask at once get one', async () => {
    const [one, two] = await Promise.all([openLocal(), openLocal()]);
    expect(originOf(one)).toBe(originOf(two));
    const all = await Promise.all(Array.from({ length: 8 }, () => devServer()));
    await Promise.all(all.slice(0, 7).map((other) => openLocal(other.port)));
    await eventually(() => expect(here.state.remote.localPorts).toEqual([port, ...all.slice(0, 7).map((other) => other.port)].sort((a, b) => a - b)));
    expect(codeOf(await phone.request('openLocal', { port: all[7]!.port, path: '/' }))).toBe('busy');
    expect((await openLocal()).startsWith(originOf(one))).toBe(true);
    await here.ask('closeLocal', { port });
    await openLocal(all[7]!.port);
  });

  test('closed, turned off or quit, nothing listens there any more, and what was open ends', async () => {
    const other = await devServer();
    const first = await signedIn();
    const second = await signedIn(other.port);
    const socket = socketTo(first.origin, first.headers);
    await eventually(() => expect(socket.isOpen).toBe(true));
    const reply = await phone.request('closeLocal', { port });
    expect(reply.ok).toBe(true);
    await eventually(() => expect(socket.isClosed).toBe(true));
    await eventually(() => expect(here.state.remote.localPorts).toEqual([other.port]));
    expect(await isHeard(first.origin)).toBe(false);
    expect((await ask(second.origin, '/', { headers: second.headers })).status).toBe(200);
    await here.ask('closeLocal', { port });
    await here.ask('setRemote', { isOn: false });
    await eventually(() => expect(here.state.remote).toMatchObject({ state: 'off', localPorts: [] }));
    expect(await isHeard(second.origin)).toBe(false);
    // Turned on again, nothing of before comes back.
    address = await turnOn(here);
    phone = await connected(new RemoteClient(address, device.headers));
    const third = await signedIn(other.port);
    expect((await ask(third.origin, '/', { headers: second.headers })).status).toBe(401);
    await quit();
    expect(await isHeard(third.origin)).toBe(false);
  });
});

describe('what a page of such a server can ask of Puffin itself', () => {
  test('nothing, though it counts as the same site and the browser sends the cookie along', async () => {
    const { origin } = await signedIn();
    const cookie = (device.headers).cookie!;
    const asked = (path: string, method = 'GET', more: Record<string, string> = {}) => ask(address, path, { method, headers: { cookie, origin, 'sec-fetch-site': 'same-site', ...more } });
    for (const [path, method] of [['/me', 'GET'], ['/me', 'DELETE'], ['/files/abc', 'GET'], ['/pair', 'POST'], ['/files', 'POST'], ['/', 'GET'], ['/me', 'OPTIONS'], ['/panel/abc/x.js', 'GET']] as const) {
      expect([path, method, (await asked(path, method, { 'content-type': 'application/json' })).status]).toEqual([path, method, 403]);
    }
    // What a browser sends without an origin: a picture or a script of it.
    for (const path of ['/me', '/files/abc']) expect((await ask(address, path, { headers: { cookie, 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'no-cors' } })).status).toBe(403);
    const socket = new RemoteClient(address, { ...device.headers, origin });
    await eventually(() => expect(socket.status).toBe(403));
    const page = await ask(address, '/', { headers: { 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'navigate' } });
    expect(page.headers).toMatchObject({ 'x-frame-options': 'DENY', 'cross-origin-resource-policy': 'same-origin', 'cross-origin-opener-policy': 'same-origin' });
  });

  test('and what that server keeps in cookies does not shut the user out of Puffin', async () => {
    const cookie = (device.headers).cookie!;
    const large = Array.from({ length: 10 }, (_, index) => `dev${index}=${'x'.repeat(3900)}`).join('; ');
    expect((await ask(address, '/me', { headers: { cookie: `${large}; ${cookie}` } })).status).toBe(200);
  });
});

describe('with Tailscale', () => {
  const to = (at: string) => new URL(at);
  const entries = (played: ReturnType<typeof playTailscale>) => Object.fromEntries(Object.entries(played.read().serve.Web ?? {}).map(([name, one]) => [name, (one.Handlers['/'] as { Proxy: string }).Proxy]));
  const withTailscale = async (played: ReturnType<typeof playTailscale>) => {
    await start(0, new FakeAgent(), 200, undefined, [], undefined, { way: (memory) => new TailscaleWay(memory, played.programs) });
    const client = await online();
    await client.ask('setRemote', { isOn: true });
    await eventually(() => expect(client.state.remote.state).toBe('on'));
    return client;
  };

  test('Tailscale leads to the proxy and never to the server, until it is closed or the next engine takes it away', async () => {
    stop();
    const played = playTailscale(folder);
    here = await withTailscale(played);
    // The door itself, on this computer, is where the played Tailscale would lead.
    const door = entries(played)[`${HOST}:443`]!;
    const asHost = (path: string, more: Record<string, string>, at = door, method = 'GET', body?: string) => ask(at, path, { method, body, headers: { host: HOST, ...more } });
    const { code } = await here.ask('startPairing', {});
    const paired = await asHost('/pair', { 'content-type': 'application/json', origin: `https://${HOST}` }, door, 'POST', JSON.stringify({ code, name: 'Phone', kind: 'browser' }));
    const headers = { cookie: paired.headers['set-cookie']![0]!.split(';')[0]!, origin: `https://${HOST}`, 'x-puffin-proof': (paired.json as unknown as { value: { proof: string } }).value.proof };
    const afar = await connected(new RemoteClient(door, { ...headers, host: HOST }));
    const url = await openLocal(port, '/', afar);
    expect(to(url).origin).toBe(`https://${HOST}:8500`);
    const proxy = entries(played)[`${HOST}:8500`]!;
    expect(proxy).not.toContain(`:${port}`);
    expect(Object.values(entries(played))).toEqual([door, proxy]);
    // Who only is in the same network of Tailscale gets nothing there.
    expect((await ask(proxy, '/', { headers: { host: `${HOST}:8500` } })).status).toBe(401);
    const signed = await ask(proxy, `${to(url).pathname}${to(url).search}`, { headers: { host: `${HOST}:8500` } });
    expect((await ask(proxy, '/', { headers: { host: `${HOST}:8500`, cookie: signed.headers['set-cookie']![0]!.split(';')[0]! } })).status).toBe(200);
    // Closed and opened again, it is at the same number: what its page saved in the browser is there again.
    await here.ask('closeLocal', { port });
    await eventually(() => expect(Object.keys(entries(played))).toEqual([`${HOST}:443`]));
    const second = await devServer();
    expect(to(await openLocal(second.port, '/', afar)).port).toBe('8501');
    expect(to(await openLocal(port, '/', afar)).port).toBe('8500');
    stop(); // As after a crash: nothing was put in order.
    expect(Object.keys(entries(played))).toHaveLength(3);
    here = await withTailscale(played);
    await eventually(() => expect(Object.keys(entries(played))).toEqual([`${HOST}:443`]));
    expect(here.state.remote.localPorts).toEqual([]);
    await here.ask('setRemote', { isOn: false });
    await eventually(() => expect(played.read().serve).toEqual({}));
    expect(played.read().calls.every((call) => /^serve (--bg --https=\d+ http:\/\/127\.0\.0\.1:\d+|--https=\d+ --set-path=\/ off)$/.test(call))).toBe(true);
  }, 30_000);

  test('when Tailscale cannot take an address away, its port refuses everybody and stays taken until it can', async () => {
    stop();
    const played = playTailscale(folder);
    here = await withTailscale(played);
    const door = entries(played)[`${HOST}:443`]!;
    const { code } = await here.ask('startPairing', {});
    const paired = await ask(door, '/pair', { method: 'POST', body: JSON.stringify({ code, name: 'Phone', kind: 'browser' }), headers: { host: HOST, 'content-type': 'application/json', origin: `https://${HOST}` } });
    const { proof } = (paired.json as unknown as { value: { proof: string } }).value;
    const afar = await connected(new RemoteClient(door, { host: HOST, cookie: paired.headers['set-cookie']![0]!.split(';')[0]!, origin: `https://${HOST}`, 'x-puffin-proof': proof }));
    await openLocal(port, '/', afar);
    const proxy = entries(played)[`${HOST}:8500`]!;
    const { status } = played.read();
    played.change({ status: null });
    await here.ask('closeLocal', { port });
    expect((await ask(proxy, '/', { headers: { host: `${HOST}:8500` } })).status).toBe(503);
    expect(here.state.remote.localPorts).toEqual([]);
    played.change({ status });
    await here.ask('setRemote', { isOn: false });
    await eventually(() => expect(played.read().serve).toEqual({}));
    await eventually(async () => expect(await isHeard(proxy)).toBe(false));
  }, 30_000);
});
