import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { withoutKeysOf } from '../src/engine/key-echo.ts';
import { askSite, type Keys, type SentKey, type Way } from '../src/engine/plugin-net.ts';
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
const none: Keys = { sent: null, all: [] };
const ask = (given: CallParams<typeof core, 'fetch'> | { url: string; [name: string]: unknown }, isReal = false, sent: SentKey | null = null) => askSite(core.calls.fetch.params.parse(given), new Set(['api.example.com']), 'Guest', new AbortController().signal, { sent, all: sent ? [sent.value] : [] }, way(isReal));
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
  expect(await refusal(askSite(core.calls.fetch.params.parse({ url: API }), new Set(['api.example.com']), 'Guest', new AbortController().signal, none, turned))).toContain('leads into your own network');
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
  const asked = askSite(core.calls.fetch.params.parse({ url: API }), new Set(['api.example.com']), 'Guest', stop.signal, none, way());
  setTimeout(() => stop.abort(), 100);
  expect(await refusal(asked)).toBe('Guest was turned off.');
  expect(await refusal(askSite(core.calls.fetch.params.parse({ url: API }), new Set(['api.example.com']), 'Guest', new AbortController().signal, none, { ...way(), ca: undefined }))).toContain('could not reach api.example.com');
});

// ---- A key of the user ----

const KEY = 'sk-Own"T3st+/key&9<x';
const inHeader: SentKey = { host: 'api.example.com', header: 'authorization', prefix: 'Bearer ', value: KEY };
const inQuery: SentKey = { host: 'api.example.com', query: 'appid', value: KEY };

test('a key goes along in its header or field, and the plugin can put nothing in its place', async () => {
  await ask({ url: '/a?q=1' }, false, inHeader);
  await ask({ url: '/a?q=1&AppId=mine&appid=mine' }, false, inQuery);
  expect(seen[0]).toMatchObject({ host: expect.stringMatching(/^api\.example\.com/) as string, url: '/a?q=1', headers: { authorization: `Bearer ${KEY}` } });
  expect([...new URL(seen[1]!.url, API).searchParams]).toEqual([['q', '1'], ['appid', KEY]]);
  expect(seen[1]!.headers).not.toHaveProperty('authorization');
  expect(await refusal(ask({ url: '/', headers: { 'X-Key': 'mine' } }, false, { host: 'api.example.com', header: 'x-key', prefix: '', value: KEY }))).toContain('Puffin itself fills in the header “x-key”');
  expect(seen).toHaveLength(2);
});

test('with a key Puffin fills in the site, whatever the plugin writes, and the site has to be one that the user agreed to', async () => {
  for (const url of [API, 'https://other.example.com/', '//other.example.com/', '/\\other.example.com/', '\\\\other.example.com', '@other.example.com/', '.other.example.com/', ':8443/', '', 'a', ' //other.example.com', '\t//other.example.com', 'http:/a']) expect([url, await refusal(ask({ url }, false, inHeader))]).toEqual([url, expect.stringContaining('only what comes after the site')]);
  expect(seen).toEqual([]);
  // What an address does with these stays on the site.
  for (const url of ['/@other.example.com/', '/..//other.example.com/', '/\t/other.example.com/', '/?https://other.example.com', '/#@other.example.com']) await ask({ url }, false, inHeader).catch(() => {});
  expect(seen.every(({ host, headers }) => /^api\.example\.com(:\d+)?$/.test(host) && headers.authorization === `Bearer ${KEY}`)).toBe(true);
  expect(await refusal(ask({ url: '/' }, false, { ...inHeader, host: 'other.example.com' }))).toContain('did not ask for the site other.example.com');
});

test('a redirect takes a key along on the same site, and never to another one', async () => {
  answer = ({ url }, response) => (url!.startsWith('/there') ? response.end('there') : response.writeHead(302, { location: url!.startsWith('/away') ? 'https://other.example.com/' : url!.startsWith('/plain') ? 'http://api.example.com/' : url!.startsWith('/port') ? 'https://api.example.com:1/' : `/there?appid=${encodeURIComponent(KEY)}` }).end());
  expect(await ask({ url: '/a' }, false, inQuery)).toMatchObject({ body: 'there' });
  expect(new URL(seen[1]!.url, API).searchParams.getAll('appid')).toEqual([KEY]);
  const count = seen.length;
  for (const path of ['/away', '/plain', '/port']) for (const key of [inQuery, inHeader]) expect(await refusal(ask({ url: path }, false, key))).toMatch(/on to another site|only use https/);
  expect(seen.slice(count).map(({ host, url }) => [host.split(':')[0], url.split('?')[0]])).toEqual(['/away', '/away', '/plain', '/plain', '/port', '/port'].map((path) => ['api.example.com', path]));
  // One that it does not follow comes back to the plugin.
  const { headers } = await ask({ url: '/a', method: 'POST', body: 'x' }, false, inQuery);
  expect(headers.location).toBe('/there?appid=[key]');
});

test('a key that a service kept is also taken out of an answer to a question without it', async () => {
  answer = (_, response) => response.end(`You are ${KEY}`);
  expect((await askSite(core.calls.fetch.params.parse({ url: API }), new Set(['api.example.com']), 'Guest', new AbortController().signal, { sent: null, all: ['another-one', KEY] }, way())).body).toBe('You are [key]');
});

/** As a service could write it. */
const each = (as: (code: string, sign: string) => string) => [...KEY].map((sign) => as(sign.charCodeAt(0).toString(16).padStart(2, '0'), sign)).join('');
const FORMS: [string, string][] = [
  ['as it is', KEY], ['in small letters', KEY.toLowerCase()], ['in capitals', KEY.toUpperCase()],
  ['in an address', encodeURIComponent(KEY)], ['in an address, twice', encodeURIComponent(encodeURIComponent(KEY))], ['all in percent', each((code) => `%${code}`)],
  ['in JSON', JSON.stringify(KEY).slice(1, -1)], ['in JSON in JSON', JSON.stringify(JSON.stringify(KEY)).slice(3, -3)], ['in JSON, by number', each((code) => `\\u00${code.toUpperCase()}`)], ['with a slash before a slash', KEY.replaceAll('/', '\\/')],
  ['in HTML', KEY.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;')], ['in HTML, by number', each((_, sign) => `&#${sign.charCodeAt(0)};`)], ['in HTML, by hex', each((code) => `&#x${code};`)],
  ['in hex', Buffer.from(KEY).toString('hex')], ['in hex with spaces', each((code) => `${code} `).trim()],
  ...['', 'a', 'ab', 'user:', 'Bearer '].flatMap((before): [string, string][] => ['', 'z', 'zz', '\r\n'].flatMap((after): [string, string][] => {
    const text = Buffer.from(before + KEY + after);
    return [[`in base64 between “${before}” and “${after.trim()}”`, text.toString('base64')], [`in base64url between “${before}” and “${after.trim()}”`, text.toString('base64url')]];
  })),
  ['in base64 in lines', Buffer.from(`Bearer ${KEY}`).toString('base64').replace(/.{10}/g, '$&\r\n')], ['in base64 in an address', encodeURIComponent(Buffer.from(KEY).toString('base64'))],
  ['in UTF-16', Buffer.from(KEY, 'utf16le').toString('latin1')],
];

test.each(FORMS)('a key that the service says back %s does not reach the plugin', async (_, form) => {
  answer = (_, response) => response.writeHead(401, { 'x-said': Buffer.from(form).toString('latin1').replace(/[\r\n\0]/g, ''), [`x-${Buffer.from(KEY).toString('hex')}`]: '1' }).end(Buffer.from(`<${form}> is wrong`, 'latin1'));
  for (const as of ['text', 'base64']) {
    const got = await ask({ url: '/', as }, false, inHeader);
    const body = as === 'text' ? got.body : Buffer.from(got.body, 'base64').toString();
    expect(body).toMatch(/^<[^>]{0,10}\[key\][^>]{0,6}> is wrong$/s);
    expect(got.headers).toHaveProperty('x-[key]');
    expect(got.headers['x-said']).toContain('[key]');
    for (const part of [KEY.slice(0, 6), ...['', 'a', 'ab'].map((before) => Buffer.from(before + KEY).toString('base64').slice(4, 10))]) expect(JSON.stringify(got).toLowerCase()).not.toContain(part.toLowerCase());
  }
});

test('a part of a key stays, so that no guess can be tested letter by letter, and all else in an answer is as it was', async () => {
  const bytes = Buffer.from(Array.from({ length: 100_000 }, (_, index) => (index * 7919) % 256));
  answer = (_, response) => response.end(bytes);
  expect(Buffer.from((await ask({ url: '/', as: 'base64' }, false, inHeader)).body, 'base64').equals(bytes)).toBe(true);
  answer = (_, response) => response.end(`${KEY.slice(0, -1)} ☃ ${KEY.slice(1)}`);
  expect((await ask({ url: '/' }, false, inHeader)).body).toBe(`${KEY.slice(0, -1)} ☃ ${KEY.slice(1)}`);
});

test('of two keys, one that begins like the other leaves nothing of that one', () => {
  expect(withoutKeysOf(['abcdefgh', 'abcdefgh-more'])(Buffer.from('["abcdefgh","abcdefgh-more"]')).toString()).toBe('["[key]","[key]"]');
});

test('the largest answer, made to be slow, is looked at in a moment', () => {
  const hide = withoutKeysOf([`${'a'.repeat(60)}b`]);
  for (const one of ['a', '\\', '%25', '&amp;', '\0', 'YWFh', '61 ']) {
    const text = Buffer.from(one.repeat(Math.ceil(5_000_000 / one.length)));
    const since = performance.now();
    hide(text);
    expect([one, performance.now() - since]).toEqual([one, expect.toSatisfy((took: number) => took < 1500)]);
  }
});

test('the certificate counts, also when the shell of the user turned that off', async () => {
  vi.stubEnv('NODE_TLS_REJECT_UNAUTHORIZED', '0');
  expect(await refusal(askSite(core.calls.fetch.params.parse({ url: '/' }), new Set(['api.example.com']), 'Guest', new AbortController().signal, { sent: inHeader, all: [KEY] }, { ...way(), ca: undefined }))).toContain('could not reach');
  vi.unstubAllEnvs();
  expect(seen).toEqual([]);
});
