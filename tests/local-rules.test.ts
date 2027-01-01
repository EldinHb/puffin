import { mkdtempSync, rmSync } from 'node:fs';
import { createServer as createHttpServer, request as httpRequest } from 'node:http';
import { createServer, type AddressInfo, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { fromServer, toServer } from '../src/engine/remote/local-headers.ts';
import { LOCAL } from '../src/engine/remote/local-page.ts';
import { LocalPages } from '../src/engine/remote/local.ts';
import { SIDE_PORTS, TailscaleWay, type Entry } from '../src/engine/remote/tailscale.ts';
import { PlayedWay, type Way } from '../src/engine/remote/way.ts';
import type { ProblemError } from '../src/protocol/index.ts';
import { eventually } from './engine-client.ts';
import { playTailscale } from './played-tailscale.ts';
import { ask } from './remote-client.ts';

// What is about the servers on localhost that needs no engine: when an address ends by itself, and what changes in a
// request and its answer.

let folder: string;
let now = 1_000_000;
let numbers: [number, number][] = [];
let pages: LocalPages;
const server = createServer((socket) => socket.end());
let port: number;
const others: Server[] = [];

const pagesWith = (way: Way) =>
  new LocalPages({
    way, doorPort: () => null, cookieId: () => '00000000', hasDevice: () => true, changed: () => {}, now: () => now,
    numbers: { get: () => numbers, set: (next) => (numbers = next) },
  });

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), 'puffin-'));
  numbers = [];
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
  pages = pagesWith(new PlayedWay(folder));
});
afterEach(() => {
  pages.release();
  for (const one of [server, ...others.splice(0)]) one.close();
  rmSync(folder, { recursive: true, force: true });
});

const signedIn = async (at = port) => {
  const url = new URL(await pages.open('phone', at, '/'));
  const answer = await ask(url.origin, url.pathname + url.search);
  return { origin: url.origin, cookie: answer.headers['set-cookie']![0]!.split(';')[0]! };
};
const isHeard = (origin: string) => ask(origin, '/').then(() => true, () => false);

test('an address that nobody asked anything for twelve hours is closed, and one in use stays', async () => {
  const { origin, cookie } = await signedIn();
  now += LOCAL.unused - 1;
  pages.sweep();
  expect((await ask(origin, '/', { headers: { cookie } })).status).not.toBe(503);
  now += LOCAL.unused - 1;
  pages.sweep();
  expect(pages.shown()).toEqual([port]);
  now += 1;
  pages.sweep();
  expect(pages.shown()).toEqual([]);
  await eventually(async () => expect(await isHeard(origin)).toBe(false));
});

test('also before the next look, as after the computer slept, a request does not bring it back', async () => {
  const { origin, cookie } = await signedIn();
  now += LOCAL.unused;
  expect(await ask(origin, '/', { headers: { cookie } }).then((answer) => answer.status, () => 'gone')).toBeOneOf([503, 'gone']);
  expect(pages.shown()).toEqual([]);
});

test('and opening it again before the next look signs nobody back in: the cookie from before is over, and so is what it still heard', async () => {
  const dev = createHttpServer((request, response) => void (request.url === '/events' ? response.writeHead(200).write('data: 1\n\n') : response.end('ok')));
  others.push(dev);
  await new Promise<void>((resolve) => dev.listen(0, '127.0.0.1', resolve));
  const at = (dev.address() as AddressInfo).port;
  const status = (origin: string, cookie: string) => ask(origin, '/', { headers: { cookie } }).then((answer) => answer.status);
  const first = await signedIn(at);
  let heard: 'nothing' | 'going on' | 'over' = 'nothing';
  const stream = httpRequest(`${first.origin}/events`, { headers: { cookie: first.cookie } }, (response) => {
    heard = 'going on';
    response.resume().on('error', () => {}).on('close', () => (heard = 'over'));
  });
  stream.on('error', () => {});
  stream.end();
  await eventually(() => expect(heard).toBe('going on'));
  now += LOCAL.unused;
  const second = await signedIn(at);
  expect([second.origin, await status(second.origin, first.cookie), await status(second.origin, second.cookie)]).toEqual([first.origin, 401, 200]);
  await eventually(() => expect(heard).toBe('over'));
  // And the twelve hours count from now.
  now += LOCAL.unused - 1;
  pages.sweep();
  expect(pages.shown()).toEqual([at]);
});

test('a number that was used is written down by the port of the server', async () => {
  const { origin } = await signedIn();
  expect(numbers).toEqual([[port, Number(new URL(origin).port)]]);
});

/** Another server on localhost. */
async function another(): Promise<number> {
  const one = createServer((socket) => socket.end());
  others.push(one);
  await new Promise<void>((resolve) => one.listen(0, '127.0.0.1', resolve));
  return (one.address() as AddressInfo).port;
}
const codeOf = (work: Promise<unknown>) => work.then(() => 'ok', (error: unknown) => (error as ProblemError).problem.code);
const withTailscale = () => {
  const played = playTailscale(folder);
  let kept: Entry[] = [];
  pages = pagesWith(new TailscaleWay({ get: () => kept, set: (entries) => (kept = entries) }, played.programs));
  return played;
};
const numberOf = async (at: number) => Number(new URL(await pages.open('phone', at, '/')).port);

test('the number of one server never goes to another, also when two were opened at once', async () => {
  withTailscale();
  const [one, two, three] = [port, await another(), await another()];
  const [first, second] = await Promise.all([numberOf(one), numberOf(two)]);
  expect(new Map(numbers)).toEqual(new Map([[one, first], [two, second]]));
  await pages.close(one);
  await pages.close(two);
  expect([first, second]).not.toContain(await numberOf(three));
  expect([await numberOf(one), await numberOf(two)]).toEqual([first, second]);
}, 30_000);

test('when every number that is left was that of another server, it says so and takes none', async () => {
  const played = withTailscale();
  numbers = SIDE_PORTS.map((at) => [1, at]);
  await expect(pages.open('phone', port, '/')).rejects.toMatchObject({ problem: { code: 'busy', message: expect.stringContaining('no address left') as string } });
  expect([pages.shown(), pages.isHolding, played.read().calls, numbers.length]).toEqual([[], false, [], SIDE_PORTS.length]);
  // Its own it still gets.
  numbers = SIDE_PORTS.map((at) => [at === 8503 ? port : 1, at]);
  expect(await numberOf(port)).toBe(8503);
}, 30_000);

/** An address is made at once, and answered when `gate` says so, as with one change of Tailscale after the other. */
class HeldWay extends PlayedWay {
  gate: Promise<void> = Promise.resolve();
  asked = 0;

  override add(proxy: number) {
    const made = super.add(proxy);
    const { gate } = this;
    this.asked++;
    return gate.then(() => made);
  }
}

test('one that is closed while it is being opened does not come back', async () => {
  const open = () => codeOf(pages.open('phone', port, '/'));
  for (const close of [() => pages.close(port), () => pages.closeAll()]) {
    // Closed while Puffin looks whether something listens there, first when it is new and then when it was open already.
    for (const isOpen of [false, true]) {
      if (isOpen) await signedIn();
      const opening = open();
      void close();
      expect([await opening, pages.shown()]).toEqual(['remote-off', []]);
      await eventually(() => expect(pages.isHolding).toBe(false));
    }
  }
});

test('and who asks after it was closed does not get the one that was on its way', async () => {
  const way = new HeldWay(folder);
  pages = pagesWith(way);
  const held = Promise.withResolvers<void>();
  way.gate = held.promise;
  const before = codeOf(pages.open('phone', port, '/'));
  await eventually(() => expect(way.asked).toBe(1));
  void pages.close(port);
  way.gate = Promise.resolve();
  const after = codeOf(pages.open('phone', port, '/'));
  held.resolve();
  expect([await before, await after, pages.shown()]).toEqual(['remote-off', 'ok', [port]]);
});

test('names and values that only look like those of Puffin or of localhost stay', () => {
  expect(toServer({ cookie: ['puffin=1; __Host-app=2; a=__Host-puffin'], referer: ['https://other.example/'] }, 3000, 'https://mac.example:8500')).toMatchObject({ cookie: 'puffin=1; __Host-app=2; a=__Host-puffin', referer: ['https://other.example/'] });
  expect(fromServer({ 'set-cookie': ['a=1; Domain=localhost.example.com', 'b=2; domain=.localhost; Secure'], location: ['http://localhost/x'] }, 80, 'https://mac.example:8500')).toEqual({ 'set-cookie': ['a=1; Domain=localhost.example.com', 'b=2; Secure'], location: ['https://mac.example:8500/x'] });
});

test('everything closed while one is still opening, as with Remote turned off, leaves no address behind', async () => {
  const opened = pages.open('phone', port, '/').then(() => 'open', () => 'refused');
  await pages.closeAll();
  expect(await opened).toBe('refused');
  expect([pages.shown(), pages.isHolding]).toEqual([[], false]);
});
