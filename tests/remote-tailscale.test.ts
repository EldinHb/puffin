import { createServer, type AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { firstVisit, SIDE_PORTS, TailscaleWay, type Entry } from '../src/engine/remote/tailscale.ts';
import { NoWay } from '../src/engine/remote/way.ts';
import { HOST, playTailscale, signedIn } from './played-tailscale.ts';

// What Puffin does with the list of what Tailscale serves, which is the user's.

let folder: string;
let kept: Entry[];
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'puffin-'));
  kept = [];
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const memory = { get: () => kept, set: (entries: Entry[]) => void (kept = entries) };
const begin = (more: Parameters<typeof playTailscale>[1] = {}) => {
  const played = playTailscale(folder, more);
  return { played, way: new TailscaleWay(memory, played.programs) };
};
const to = (port: number) => `http://127.0.0.1:${port}`;
const web = (port: number, proxy: string, more = {}) => ({ [`${HOST}:${port}`]: { Handlers: { '/': { Proxy: proxy }, ...more } } });
const problemOf = (work: Promise<unknown>) => work.then(() => null, (error: unknown) => (error as NoWay).problem);

test('it takes 443, changes nothing when it is right already, and leaves nothing behind', async () => {
  const { played, way } = begin();
  expect(await way.open(5001)).toBe(`https://${HOST}`);
  expect(await way.open(5001)).toBe(`https://${HOST}`);
  expect(played.read()).toMatchObject({ calls: [`serve --bg --https=443 ${to(5001)}`], serve: { TCP: { 443: { HTTPS: true } }, Web: web(443, to(5001)) } });
  expect(way.isLeft()).toBe(true);
  await way.close();
  expect(played.read().serve).toEqual({});
  expect(way.isLeft()).toBe(false);
  await way.close();
  expect(played.read().calls).toHaveLength(2);
});

test('after another start with another port it corrects its own entry, also when it was cut off before it knew that it was there', async () => {
  const { played, way } = begin();
  await way.open(5001);
  expect(await way.open(5002)).toBe(`https://${HOST}`);
  expect(played.read().serve.Web).toEqual(web(443, to(5002)));
  kept = [{ port: 443, target: to(5003) }, { port: 443, target: to(5002) }]; // Written down, and then the engine was gone.
  await way.open(5003);
  expect(played.read().serve.Web).toEqual(web(443, to(5003)));
  expect(kept).toEqual([{ port: 443, target: to(5003), host: HOST, node: 'nMAC' }]);
});

test.each([
  ['a page', { TCP: { 443: { HTTPS: true } }, Web: web(443, to(3000)) }],
  ['only a path', { TCP: { 443: { HTTPS: true } }, Web: { [`${HOST}:443`]: { Handlers: { '/docs': { Path: '/x' } } } } }],
  ['something that is no web page', { TCP: { 443: { TCPForward: '127.0.0.1:22' } } }],
  ['a page with Funnel', { TCP: { 443: { HTTPS: true } }, Web: web(443, to(3000)), AllowFunnel: { [`${HOST}:443`]: true } }],
  ['something for as long as a terminal is open', { Foreground: { abc: { TCP: { 443: { HTTPS: true } }, Web: web(443, to(3000)) } } }],
])('what the user serves on 443 stays, on and off: %s', async (_, serve) => {
  const { played, way } = begin({ serve });
  expect(await way.open(5001)).toBe(`https://${HOST}:8443`);
  expect(await way.open(5001)).toBe(`https://${HOST}:8443`);
  expect(played.read().serve).toMatchObject(serve);
  await way.close();
  expect(played.read().serve).toEqual({ ...serve, ...(!('Web' in serve) && 'TCP' in serve && { Web: undefined }) });
  expect(played.read().calls.every((call) => call.includes('--https=8443'))).toBe(true);
});

test('when the user puts something of their own in its place, that stays and Puffin goes elsewhere', async () => {
  const { played, way } = begin();
  await way.open(5001);
  played.change({ serve: { TCP: { 443: { HTTPS: true } }, Web: web(443, to(3000)) } });
  expect(await way.open(5001)).toBe(`https://${HOST}:8443`);
  expect(played.read().serve.Web).toEqual({ ...web(443, to(3000)), ...web(8443, to(5001)) });
  played.change({ serve: { TCP: { 443: { HTTPS: true }, 8443: { HTTPS: true } }, Web: { ...web(443, to(3000)), ...web(8443, to(4000)) } } });
  const { calls } = played.read();
  await way.close();
  expect(played.read()).toMatchObject({ calls, serve: { Web: { ...web(443, to(3000)), ...web(8443, to(4000)) } } });
});

test('a path of the user beside it stays, and so does the port that the devices know', async () => {
  const { played, way } = begin({ serve: { TCP: { 443: { HTTPS: true } }, Web: web(443, to(3000)) } });
  await way.open(5001);
  played.change({ serve: { TCP: { 8443: { HTTPS: true } }, Web: web(8443, to(5001), { '/docs': { Path: '/x' } }) } });
  expect(await way.open(5001)).toBe(`https://${HOST}:8443`);
  await way.close();
  expect(played.read().serve.Web).toEqual({ [`${HOST}:8443`]: { Handlers: { '/docs': { Path: '/x' } } } });
});

test('with Funnel on for its own address it says so, and changes nothing', async () => {
  const { played, way } = begin();
  await way.open(5001);
  played.change({ serve: { ...played.read().serve, AllowFunnel: { [`${HOST}:443`]: true } } });
  expect(await problemOf(way.open(5001))).toMatchObject({ code: 'open-to-all' });
  expect(played.read().calls).toHaveLength(1);
  await way.close();
  expect(played.read().serve).toEqual({});
});

describe('after this computer got another name', () => {
  const NOW = 'studio.example.ts.net';
  const renamed = { ...signedIn, Self: { ...signedIn.Self, DNSName: `${NOW}.` } };
  const webs = (...all: [string, number, string][]) => Object.fromEntries(all.map(([host, port, proxy]) => [`${host}:${port}`, { Handlers: { '/': { Proxy: proxy } } }]));

  test('it goes on at the same port, and turned off nothing leads here under either name', async () => {
    const { played, way } = begin();
    await way.open(5001);
    played.change({ status: renamed });
    expect(await way.open(5001)).toBe(`https://${NOW}`);
    expect(played.read().serve.Web).toEqual(webs([HOST, 443, to(5001)], [NOW, 443, to(5001)]));
    await way.close(); // Tailscale closes the port for both, and can take only the new name from its list.
    expect(played.read().serve).toEqual({ Web: webs([HOST, 443, to(5001)]) });
    // So it still knows the old one as its own.
    expect(await way.open(5002)).toBe(`https://${NOW}`);
    await way.close();
    played.change({ status: signedIn });
    await way.close();
    expect(played.read().serve).toEqual({});
    expect(way.isLeft()).toBe(false);
  });

  test.each([['the same', 443], ['another', 8443]])('what the user has under the new name on %s port stays', async (_, port) => {
    const { played, way } = begin();
    await way.open(5001);
    const serve = { TCP: { 443: { HTTPS: true }, [port]: { HTTPS: true } }, Web: webs([HOST, 443, to(5001)], [NOW, port, to(3000)]) };
    played.change({ status: renamed, serve });
    const { calls } = played.read();
    expect(await problemOf(way.close())).toMatchObject({ code: 'not-undone', fix: expect.stringContaining(`${HOST}:443`) as string });
    expect(played.read()).toMatchObject({ calls, serve });
    expect(way.isLeft()).toBe(true);
    // Also when it goes elsewhere because of that.
    expect(await way.open(5001)).toBe(port === 443 ? `https://${NOW}:8443` : `https://${NOW}`);
    await way.close().catch(() => {});
    expect(played.read().serve.Web).toMatchObject(webs([NOW, port, to(3000)]));
    played.change({ status: signedIn });
    await way.close().catch(() => {});
    expect(played.read().serve.Web).toMatchObject(webs([NOW, port, to(3000)]));
    expect(played.read().serve.TCP).toMatchObject({ [port]: { HTTPS: true } });
  });

  test('a path of the user beside it under the old name keeps its port, on and off, until the old name is back', async () => {
    const { played, way } = begin();
    await way.open(5001);
    const docs = { '/docs': { Path: '/x' } };
    const old = { [`${HOST}:443`]: { Handlers: { '/': { Proxy: to(5001) }, ...docs } } };
    played.change({ status: renamed, serve: { TCP: { 443: { HTTPS: true } }, Web: old } });
    expect(await way.open(5001)).toBe(`https://${NOW}:8443`);
    expect(await problemOf(way.close())).toMatchObject({ code: 'not-undone', fix: expect.stringContaining(`${HOST}:443`) as string });
    expect(played.read().serve).toEqual({ TCP: { 443: { HTTPS: true } }, Web: old });
    // Also when Puffin was on that port under the new name already, before the user put it there.
    kept = [HOST, NOW].map((host) => ({ port: 443, target: to(5001), host, node: 'nMAC' }));
    const both = { TCP: { 443: { HTTPS: true } }, Web: { ...old, ...webs([NOW, 443, to(5001)]) } };
    played.change({ serve: both });
    expect(await problemOf(way.close())).toMatchObject({ code: 'not-undone', fix: expect.stringContaining('you serve something on the same port') as string });
    expect(played.read().serve).toEqual(both);
    expect(await way.open(5001)).toBe(`https://${NOW}:8443`);
    expect(played.read().serve).toMatchObject(both);
    played.change({ status: signedIn, serve: { TCP: { 443: { HTTPS: true } }, Web: old } });
    await way.close();
    expect(played.read().serve).toEqual({ TCP: { 443: { HTTPS: true } }, Web: { [`${HOST}:443`]: { Handlers: docs } } });
    expect(way.isLeft()).toBe(false);
  });

  test('without a name now, nothing is changed or forgotten', async () => {
    const { played, way } = begin();
    await way.open(5001);
    played.change({ status: { ...signedIn, Self: { ID: '', DNSName: '' } } });
    const before = played.read();
    expect(await problemOf(way.close())).toMatchObject({ code: 'not-running' });
    expect(played.read()).toEqual(before);
    expect(way.isLeft()).toBe(true);
  });
});

test('what was made with another account is left until that is back, and not forgotten', async () => {
  const { played, way } = begin();
  await way.open(5001);
  const { serve } = played.read();
  // Each account has a list of its own. The name can be the same.
  played.change({ status: { ...signedIn, Self: { ...signedIn.Self, ID: 'nOTHER' } }, serve: {} });
  expect(await problemOf(way.close())).toMatchObject({ code: 'not-undone' });
  await way.open(5001);
  expect(await problemOf(way.close())).toMatchObject({ code: 'not-undone' });
  expect(played.read().serve).toEqual({});
  played.change({ status: signedIn, serve });
  await way.close();
  expect(played.read().serve).toEqual({});
  expect(way.isLeft()).toBe(false);
});

test('the same address in a terminal of the user is not Puffin’s', async () => {
  const { played, way } = begin();
  await way.open(5001);
  const serve = { Foreground: { abc: { TCP: { 443: { HTTPS: true } }, Web: web(443, to(5001)) } } };
  played.change({ serve });
  const { calls } = played.read();
  await way.close();
  expect(played.read()).toMatchObject({ calls, serve });
});

test('when everything is taken it says so', async () => {
  const ports = [443, 8443, 10_000, ...Array.from({ length: 20 }, (_, index) => 8444 + index)];
  const { played, way } = begin({ serve: { TCP: Object.fromEntries(ports.map((port) => [port, { TCPForward: '127.0.0.1:22' }])) } });
  expect(await problemOf(way.open(5001))).toMatchObject({ code: 'port-in-use' });
  expect(played.read().calls).toEqual([]);
});

describe('it tells apart what is in the way', () => {
  test.each([
    ['not-running', null],
    ['not-running', { ...signedIn, BackendState: 'Stopped' }],
    ['not-running', { ...signedIn, BackendState: 'Starting' }],
    ['signed-out', { ...signedIn, BackendState: 'NeedsLogin' }],
    ['not-approved', { ...signedIn, BackendState: 'NeedsMachineAuth' }],
    ['dns-off', { ...signedIn, CurrentTailnet: { MagicDNSEnabled: false } }],
    ['dns-off', { ...signedIn, Self: { DNSName: '' } }],
    ['https-off', { ...signedIn, CertDomains: null }],
  ])('%s', async (code, status) => {
    const { played, way } = begin({ status });
    expect(await problemOf(way.open(5001))).toMatchObject({ code });
    expect(played.read().calls).toEqual([]);
  });

  test('not-installed', async () => {
    expect(await problemOf(new TailscaleWay(memory, () => Promise.resolve([])).open(5001))).toMatchObject({ code: 'not-installed', link: 'https://tailscale.com/download' });
  });

  test('that Serve is not allowed yet, when Tailscale gives a page and waits for the user there', async () => {
    const { way } = begin({ serving: 'page' });
    expect(await problemOf(way.open(5001))).toMatchObject({ code: 'other', message: 'Your Tailscale network does not allow Serve yet', link: 'https://login.tailscale.com/f/serve?node=abc' });
  });

  test('other, with the words of Tailscale, and also when it says that all went well', async () => {
    const { played, way } = begin({ serving: 'refuses' });
    expect(await problemOf(way.open(5001))).toMatchObject({ code: 'other', fix: 'It said: “Access denied: serve config denied”.' });
    played.change({ serving: 'nothing' });
    expect(await problemOf(way.open(5001))).toMatchObject({ code: 'other' });
  });

  test('a list that it cannot read is not an empty one', async () => {
    const { played, way } = begin();
    played.change({ serve: { TCP: 'something new' } as never });
    expect(await problemOf(way.open(5001))).toMatchObject({ code: 'other' });
    expect(played.read().calls).toEqual([]);
  });
});

test('what it cannot take away now is not forgotten', async () => {
  const { played, way } = begin();
  await way.open(5001);
  played.change({ status: null });
  expect(await problemOf(way.close())).toMatchObject({ code: 'not-running' });
  expect(way.isLeft()).toBe(true);
  played.change({ status: signedIn });
  await way.close();
  expect(played.read().serve).toEqual({});
});

test('with a second program that does not reach the app, the one that does is used', async () => {
  const { played } = begin();
  const way = new TailscaleWay(memory, async () => [{ path: '/usr/bin/false', env: {} }, { path: join(folder, 'gone'), env: {} }, ...(await played.programs())]);
  expect(await way.open(5001)).toBe(`https://${HOST}`);
});

test('the first visit tries again until the address answers, and not for ever', async () => {
  let tries = 0;
  const server = createServer((socket) => (tries++, socket.destroy()));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await firstVisit(`https://localhost:${port}`, 1500);
  server.close();
  expect(tries).toBe(2);
});

describe('the addresses beside that of Puffin, for servers on localhost', () => {
  const proxies = (played: ReturnType<typeof playTailscale>) => Object.fromEntries(Object.entries(played.read().serve.Web ?? {}).map(([name, one]) => [name.slice(HOST.length + 1), (one.Handlers['/'] as { Proxy: string }).Proxy]));

  test('each has a number of its own from 8500, and only its own is taken away', async () => {
    const { played, way } = begin();
    await way.open(5001);
    expect(await way.add(6001, null, [])).toEqual({ address: `https://${HOST}:8500`, at: 8500 });
    expect((await way.add(6002, null, [])).at).toBe(8501);
    expect((await way.add(6001, null, [])).at).toBe(8500); // Asked again, nothing changes.
    expect(played.read().calls).toHaveLength(3);
    expect([way.leadsTo(6001), way.leadsTo(5001), way.leadsTo(6003)]).toEqual([true, false, false]);
    await way.remove(6001);
    await way.remove(6001);
    expect(proxies(played)).toEqual({ 443: to(5001), 8501: to(6002) });
    await way.close();
    expect(played.read().serve).toEqual({});
    expect(way.isLeft()).toBe(false);
  });

  test('it takes the number of before when it can, and stays away from those of others', async () => {
    const { way } = begin();
    await way.open(5001);
    expect((await way.add(6001, 8507, [8500])).at).toBe(8507);
    expect((await way.add(6002, 8507, [8500])).at).toBe(8501);
    expect((await way.add(6003, 443, [])).at).toBe(8500); // 443 is not one of these.
  });

  test('what the user serves there stays, also with Funnel or in a terminal', async () => {
    const serve = {
      TCP: { 8500: { HTTPS: true }, 8501: { TCPForward: '127.0.0.1:22' }, 8503: { HTTPS: true } },
      Web: { ...web(8500, to(3000)), ...web(8503, to(3001)) },
      AllowFunnel: { [`${HOST}:8502`]: true },
      Foreground: { abc: { TCP: { 8504: { HTTPS: true } }, Web: web(8504, to(3002)) } },
    };
    const { played, way } = begin({ serve });
    await way.open(5001);
    expect((await way.add(6001, 8500, [])).at).toBe(8505);
    await way.close();
    expect(played.read().serve).toMatchObject(serve);
    expect(played.read().calls.every((call) => /--https=(443|8505)\b/.test(call))).toBe(true);
  });

  test('when the user puts something of their own in its place, that stays and it goes elsewhere', async () => {
    const { played, way } = begin();
    await way.open(5001);
    await way.add(6001, null, []);
    played.change({ serve: { TCP: { 443: { HTTPS: true }, 8500: { HTTPS: true } }, Web: { ...web(443, to(5001)), ...web(8500, to(3000)) } } });
    expect((await way.add(6001, 8500, [])).at).toBe(8501);
    await way.remove(6001);
    expect(proxies(played)).toEqual({ 443: to(5001), 8500: to(3000) });
    expect(kept).toHaveLength(1);
  });

  test('they never move the address of Puffin, which devices know', async () => {
    const { played, way } = begin();
    await way.open(5001);
    await way.add(6001, null, []);
    expect(await way.open(5001)).toBe(`https://${HOST}`);
    // Somebody takes 443: it goes where it would go without them.
    played.change({ serve: { TCP: { 443: { HTTPS: true }, 8500: { HTTPS: true } }, Web: { ...web(443, to(3000)), ...web(8500, to(6001)) } } });
    expect(await way.open(5001)).toBe(`https://${HOST}:8443`);
    played.change({ serve: { TCP: { 8443: { HTTPS: true }, 8500: { HTTPS: true } }, Web: { ...web(8443, to(5001)), ...web(8500, to(6001)) } } });
    expect(await way.open(5001)).toBe(`https://${HOST}:8443`);
    expect(proxies(played)).toEqual({ 8443: to(5001), 8500: to(6001) });
  });

  test('those of an engine before this one go with the next look, those of this one stay', async () => {
    const { played, way } = begin();
    await way.open(5001);
    await way.add(6001, null, []);
    const next = new TailscaleWay(memory, played.programs);
    await next.add(6002, null, []);
    expect(await next.open(5001)).toBe(`https://${HOST}`);
    expect(proxies(played)).toEqual({ 443: to(5001), 8501: to(6002) });
    expect(kept.map((entry) => entry.target)).toEqual([to(5001), to(6002)]);
  });

  test('asked for all at once, one thing happens at a time and nothing is lost', async () => {
    const { played, way } = begin({ serving: 'slowly' });
    await Promise.all([way.open(5001), way.add(6001, null, []), way.add(6002, null, []), way.open(5001), way.add(6003, null, [])]);
    expect(proxies(played)).toEqual({ 443: to(5001), 8500: to(6001), 8501: to(6002), 8502: to(6003) });
    await Promise.all([way.remove(6001), way.open(5001), way.remove(6003)]);
    expect(proxies(played)).toEqual({ 443: to(5001), 8501: to(6002) });
    expect(kept).toHaveLength(2);
  }, 30_000);

  test('it is written down before it is made, and what cannot be taken away now goes later', async () => {
    const { played, way } = begin();
    await way.open(5001);
    played.change({ serving: 'nothing' });
    expect(await problemOf(way.add(6001, null, []))).toMatchObject({ code: 'other' });
    expect(kept).toMatchObject([{ port: 443 }, { port: 8500, side: true }]);
    played.change({ serving: undefined });
    await way.remove(6001);
    expect(kept).toHaveLength(1);
    await way.add(6002, null, []);
    const { status } = played.read();
    played.change({ status: null });
    expect(await problemOf(way.remove(6002))).toMatchObject({ code: 'not-running' });
    expect([way.leadsTo(6002), way.isLeft()]).toEqual([true, true]);
    played.change({ status });
    await way.open(5001);
    expect(way.leadsTo(6002)).toBe(false);
    expect(proxies(played)).toEqual({ 443: to(5001) });
  });

  test('when all of them are taken it says so', async () => {
    const { way } = begin({ serve: { TCP: Object.fromEntries(SIDE_PORTS.map((port) => [port, { TCPForward: '127.0.0.1:22' }])) } });
    await way.open(5001);
    expect(await problemOf(way.add(6001, null, []))).toMatchObject({ code: 'port-in-use' });
  });
});
