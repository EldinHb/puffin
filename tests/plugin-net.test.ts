import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { askSite, type Way } from '../src/engine/plugin-net.ts';
import { core, type CallParams } from '../src/plugin-api/index.ts';
import { reachOfAddress } from '../src/system/reach.ts';

// What a plugin gets of a site. All of it goes to a server of our own on this computer; the names are made up.

let server: Server;
let ca: string;
let answer: (request: IncomingMessage, response: ServerResponse) => void;
const seen: { host: string; method: string; url: string; headers: IncomingMessage['headers']; body: string }[] = [];
/** Where each name leads. */
const NAMES: Record<string, string[]> = { 'api.example.com': ['127.0.0.1'], 'other.example.com': ['127.0.0.1'] };

beforeAll(async () => {
  const folder = mkdtempSync(join(tmpdir(), 'puffin-net-'));
  const [key, cert] = [join(folder, 'key.pem'), join(folder, 'cert.pem')];
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '2', '-subj', '/CN=example.com', '-addext', 'subjectAltName=DNS:*.example.com', '-keyout', key, '-out', cert], { stdio: 'ignore' });
  ca = readFileSync(cert, 'utf8');
  server = createServer({ key: readFileSync(key), cert: ca }, (request, response) => {
    let body = '';
    request.on('data', (part) => (body += String(part)));
    request.on('end', () => {
      seen.push({ host: request.headers.host!, method: request.method!, url: request.url!, headers: request.headers, body });
      answer(request, response);
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  rmSync(folder, { recursive: true });
});
afterAll(() => void server.close());
beforeEach(() => {
  seen.length = 0;
  answer = (_, response) => response.end('hello');
});

/** Only the rule for addresses is real when a test says so; else this computer counts as the internet. */
const way = (isReal = false): Way => ({
  port: (server.address() as AddressInfo).port, ca,
  lookup: ((host: string, _: object, done: (error: Error | null, all: { address: string; family: number }[]) => void) => done(null, (NAMES[host] ?? []).map((address) => ({ address, family: address.includes(':') ? 6 : 4 })))) as unknown as Way['lookup'],
  isPublic: isReal ? (address) => reachOfAddress(address) === 'internet' : () => true,
});
const ask = (given: CallParams<typeof core, 'fetch'> | { url: string; [name: string]: unknown }, isReal = false) => askSite(core.calls.fetch.params.parse(given), new Set(['api.example.com']), 'Guest', new AbortController().signal, way(isReal));
const refusal = (work: Promise<unknown>) => work.then(() => 'It worked.', (error: Error) => error.message);
const API = 'https://api.example.com';

test('it gets what the site says, also an error, and nothing of the user goes along', async () => {
  answer = (_, response) => response.writeHead(404, { 'set-cookie': 'a=b', 'x-left': '3' }).end('none ☃');
  expect(await ask({ url: `${API}/a?b=c#d`, headers: { Accept: 'application/json', 'X-Api': '1' } })).toMatchObject({ status: 404, body: 'none ☃', headers: { 'x-left': '3' } });
  expect((await ask({ url: API })).headers).not.toHaveProperty('set-cookie');
  expect(seen[0]).toMatchObject({ method: 'GET', url: '/a?b=c', body: '' });
  expect(Object.keys(seen[0]!.headers).sort()).toEqual(['accept', 'accept-encoding', 'connection', 'host', 'user-agent', 'x-api']);
  answer = (_, response) => response.end(Buffer.from([0, 255]));
  expect((await ask({ url: API, as: 'base64', method: 'POST', body: '{"é":1}', headers: { 'content-type': 'application/json' } })).body).toBe('AP8=');
  expect(seen.at(-1)).toMatchObject({ method: 'POST', body: '{"é":1}' });
});

test('only over https, on exactly the sites that it named, and without a sign-in', async () => {
  for (const url of ['http://api.example.com', 'https://api.example.com:8443', 'https://a:b@api.example.com', 'https://other.example.com', 'https://xapi.example.com', 'https://api.example.com.', 'https://127.0.0.1', 'file:///etc/hosts', 'ftp://api.example.com', 'x']) expect([url, await refusal(ask({ url }))]).toEqual([url, expect.stringMatching(/did not ask for|only use https|no name or password|no address/)]);
  for (const name of ['Authorization', 'Cookie', 'Host', 'Connection', 'Transfer-Encoding', 'Content-Length', 'Proxy-Authorization', 'X-Forwarded-For', 'X-HTTP-Method-Override', 'Origin', 'a b']) expect([name, await refusal(ask({ url: API, headers: { [name]: 'x' } }))]).toEqual([name, expect.stringContaining('cannot send the header')]);
  expect(await refusal(ask({ url: API, headers: { 'x-a': 'x\r\nauthorization: y' } }))).toContain('plain letters');
  expect(await refusal(ask({ url: API, body: 'x' }))).toContain('Nothing can be sent along');
  expect(seen).toEqual([]);
});

test('a name that leads into the network of the user is refused before anything is sent', async () => {
  for (const all of [['127.0.0.1'], ['10.0.0.8'], ['192.168.1.1'], ['169.254.169.254'], ['::1'], ['fd00::1'], ['::ffff:127.0.0.1'], ['64:ff9b::7f00:1'], ['93.184.216.34', '10.0.0.8'], []]) {
    NAMES['api.example.com'] = all;
    expect([all, await refusal(ask({ url: API }, true))]).toEqual([all, expect.stringContaining('leads into your own network')]);
  }
  NAMES['api.example.com'] = ['127.0.0.1'];
  expect(seen).toEqual([]);
  // The second lock: the address that it is really connected to.
  let count = 0;
  const turned = { ...way(), isPublic: () => count++ === 0 };
  expect(await refusal(askSite(core.calls.fetch.params.parse({ url: API }), new Set(['api.example.com']), 'Guest', new AbortController().signal, turned))).toContain('leads into your own network');
  expect(seen).toEqual([]);
});

test('a redirect is followed on the same site only, and never with what was sent', async () => {
  answer = ({ url }, response) => (url === '/there' ? response.end('there') : response.writeHead(302, { location: url === '/round' ? '/round' : url === '/away' ? 'https://other.example.com/' : url === '/plain' ? 'http://api.example.com/' : url === '/port' ? 'https://api.example.com:1/' : '/there' }).end());
  expect(await ask({ url: `${API}/a` })).toMatchObject({ status: 200, body: 'there' });
  expect(await refusal(ask({ url: `${API}/away` }))).toContain('on to another site');
  expect(await refusal(ask({ url: `${API}/plain` }))).toContain('only use https');
  expect(await refusal(ask({ url: `${API}/port` }))).toContain('only use https');
  expect(await refusal(ask({ url: `${API}/round` }))).toContain('without end');
  expect(seen.every(({ host }) => host.startsWith('api.example.com'))).toBe(true);
  const count = seen.length;
  expect(await ask({ url: `${API}/a`, method: 'POST', body: 'x' })).toMatchObject({ status: 302, headers: { location: '/there' } });
  expect(seen).toHaveLength(count + 1);
});

test('too much is cut off, a stop ends it, and a certificate of someone else is refused', async () => {
  answer = (_, response) => void response.end(Buffer.alloc(6_000_000));
  expect(await refusal(ask({ url: API }))).toContain('more than 5 MB');
  answer = (_, response) => void response.writeHead(200, { 'content-encoding': 'gzip' }).end('x');
  expect(await refusal(ask({ url: API }))).toContain('did not ask for');
  answer = () => {};
  const stop = new AbortController();
  const asked = askSite(core.calls.fetch.params.parse({ url: API }), new Set(['api.example.com']), 'Guest', stop.signal, way());
  setTimeout(() => stop.abort(), 100);
  expect(await refusal(asked)).toBe('Guest was turned off.');
  expect(await refusal(askSite(core.calls.fetch.params.parse({ url: API }), new Set(['api.example.com']), 'Guest', new AbortController().signal, { ...way(), ca: undefined }))).toContain('could not reach api.example.com');
});
