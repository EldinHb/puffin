import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { askSite } from '../src/engine/plugin-net.ts';
import { folder, online, openTrusted, start, stop, TestClient } from './engine-client.ts';

// The keys that a user gives for plugins, from the page of the plugin to the request. What then goes over the line is in
// plugin-net.test.ts.

vi.mock('../src/engine/plugin-net.ts', () => ({ askSite: vi.fn(), askToken: vi.fn() }));
const asked = vi.mocked(askSite);

const KEY = 'sk-very-own-key-1';
const PLUGIN = { id: 'sky', name: 'Sky', description: '', version: '1.0', api: 1, permissions: [{ right: 'network', hosts: ['api.example.com', 'b.example.com'] }], keys: [{ id: 'main', host: 'api.example.com', header: 'X-Key' }] };
let client: TestClient;
let source: string;

beforeEach(async () => {
  asked.mockReset().mockResolvedValue({ status: 200, headers: {}, body: 'fine' });
  source = mkdtempSync(join(tmpdir(), 'puffin-keys-'));
  client = await online();
  await install();
});
afterEach(() => rmSync(source, { recursive: true, force: true }));

async function install(change: object = {}, from = source) {
  writeFileSync(join(from, 'plugin.json'), JSON.stringify({ ...PLUGIN, ...change }));
  await client.ask('installPlugin', { proposalId: (await client.ask('lookAtPlugin', { from })).proposal.id });
}
const sky = () => client.state.plugins.find(({ id }) => id === 'sky')!;
const states = () => sky().outside!.keys;
/** Not a real one: it only does not look like the key. */
const seal = (text: string) => Buffer.from(text).toString('hex');
const unseal = (sealed: string) => Buffer.from(sealed, 'hex').toString();

/** As the app does it. */
async function give(key = KEY) {
  const which = { pluginId: 'sky', keyId: 'main' };
  const { binding } = await client.ask('bindPluginKey', { ...which, hash: sky().outside!.hash });
  await client.ask('putPluginKey', { ...which, binding, key, sealed: seal(JSON.stringify({ binding, key })) });
}
async function openAll(open: (sealed: string) => string | null = unseal) {
  const { keys } = await client.ask('closedPluginKeys', {});
  await client.ask('openPluginKeys', { keys: keys.map((one) => ({ ...one, text: open(one.sealed) })) });
}
async function fetchIt(given: object = { url: '/', key: 'main' }, byUser?: boolean) {
  const projectId = await openTrusted(client, folder);
  const reply = await client.request('callPlugin', { pluginId: 'puffin', name: 'fetch', params: given, from: { pluginId: 'sky', hash: sky().outside!.hash, projectId, chatId: null }, byUser });
  return reply.ok ? (reply.value.value as { body: string }).body : `${reply.problem.code}: ${reply.problem.message}`;
}
async function again() {
  client.close();
  stop();
  await start();
  client = await online(new TestClient());
}
const kept = () => JSON.parse(readFileSync(join(folder, 'plugin-keys.json'), 'utf8')) as { sealed: string; binding: string; keyId: string }[];

test('a key goes along when the plugin names it, and only its state is ever told', async () => {
  expect(states()).toEqual({});
  expect(await fetchIt()).toBe('no-key: Sky needs your key for api.example.com.');
  expect(await fetchIt({ url: '/', key: 'other' })).toContain('no-access: Sky did not ask for a key');
  expect(asked).not.toHaveBeenCalled();
  // What needs no key works without it.
  expect(await fetchIt({ url: 'https://b.example.com/' })).toBe('fine');
  expect(asked.mock.lastCall![4]).toMatchObject({ sent: null, all: [] });

  await give();
  expect(states()).toEqual({ main: { state: 'there', savedAt: expect.any(Number) as number, usedAt: null, isRefused: false } });
  expect(await fetchIt()).toBe('fine');
  expect(asked.mock.lastCall![4]).toMatchObject({ sent: { host: 'api.example.com', header: 'x-key', prefix: '', value: KEY }, all: [KEY] });
  expect(states().main!.usedAt).toBeGreaterThan(Date.now() - 60_000);
  await fetchIt({ url: 'https://b.example.com/' });
  expect(asked.mock.lastCall![4]).toMatchObject({ sent: null, all: [KEY] });

  expect(JSON.stringify(client.messages)).not.toContain(KEY);
  // The database, what is written beside it, and all else in the data folder.
  const files = readdirSync(folder, { recursive: true, withFileTypes: true }).filter((one) => one.isFile()).map((one) => join(one.parentPath, one.name));
  expect(files.some((one) => one.endsWith('plugin-keys.json'))).toBe(true);
  expect(files.filter((one) => readFileSync(one).includes(KEY))).toEqual([]);
  expect(files.filter((one) => !one.endsWith('plugin-keys.json') && readFileSync(one).includes(seal(KEY)))).toEqual([]);
  expect(statSync(join(folder, 'plugin-keys.json')).mode & 0o777).toBe(0o600);
});

test('a service that does not take it is said, until it takes one', async () => {
  await give();
  asked.mockResolvedValue({ status: 401, headers: {}, body: '' });
  await fetchIt();
  expect(states().main!.isRefused).toBe(true);
  asked.mockResolvedValue({ status: 403, headers: {}, body: '' }); // That can be about this one request.
  await fetchIt();
  expect(states().main!.isRefused).toBe(false);
  asked.mockResolvedValue({ status: 401, headers: {}, body: '' });
  await fetchIt();
  await give('sk-another-key');
  expect(states().main).toMatchObject({ isRefused: false, usedAt: null });
  // The answer to the old one comes when there is a new one.
  asked.mockImplementation(async () => (await give('sk-a-third-key'), { status: 401, headers: {}, body: '' }));
  await fetchIt();
  expect(states().main).toMatchObject({ isRefused: false, usedAt: null });
  expect(kept()).toHaveLength(1);
});

test('after a restart the app opens it, a request waits for that, and a Keychain that stays shut is said', async () => {
  await give();
  await again();
  expect(states().main!.state).toBe('locked');
  await openTrusted(client, folder);
  const waiting = fetchIt();
  await new Promise((done) => setTimeout(done, 300)); // The app takes its time.
  expect(asked).not.toHaveBeenCalled();
  await openAll();
  expect(await waiting).toBe('fine');
  expect(asked.mock.lastCall![4].sent).toMatchObject({ value: KEY });
  expect((await client.ask('closedPluginKeys', {})).keys).toEqual([]);

  await again();
  await openAll(() => null);
  expect(states().main!.state).toBe('lost');
  expect(await fetchIt()).toContain('The keychain of this Mac did not open');
  await openAll(); // The next connection tries again.
  expect(await fetchIt()).toBe('fine');
});

test('it is gone at once with Remove and with the plugin, also when the plugin comes back', async () => {
  await give();
  await client.ask('removePluginKey', { pluginId: 'sky', keyId: 'main' });
  expect([states(), kept()]).toEqual([{}, []]);
  expect(await fetchIt()).toContain('no-key');
  await give();
  await client.ask('removePlugin', { pluginId: 'sky' });
  expect(kept()).toEqual([]);
  await client.ask('undoRemovePlugin', { pluginId: 'sky' });
  expect(states()).toEqual({});
  expect(await fetchIt()).toContain('no-key');
});

test('an update keeps it only for the same site and way, and going back does not bring it back', async () => {
  await give();
  const old = sky().outside!.hash;
  await install({ version: '1.1' });
  expect(states().main!.state).toBe('there');
  for (const key of [{ id: 'main', host: 'b.example.com', header: 'X-Key' }, { id: 'main', host: 'api.example.com', header: 'X-Other' }, { id: 'main', host: 'api.example.com', header: 'X-Key', prefix: 'Key ' }, { id: 'main', host: 'api.example.com', query: 'key' }, { id: 'second', host: 'api.example.com', header: 'X-Key' }]) {
    await install({ version: '2.0', keys: [key] });
    expect([key, states(), kept()]).toEqual([key, {}, []]);
    await install({ version: '1.1' });
    expect(states()).toEqual({});
    await give();
  }
  await install({ version: '3.0', keys: [] });
  await client.request('usePluginVersion', { pluginId: 'sky', hash: old });
  expect(kept()).toEqual([]);
});

test('a plugin with the same id from elsewhere never gets it, also not when the first one is gone', async () => {
  await give();
  const other = mkdtempSync(join(tmpdir(), 'puffin-keys-'));
  try {
    await install({}, other).catch(() => {});
    expect(sky().outside!.origin.address).toContain(source.split('/').at(-1));
    await client.ask('removePlugin', { pluginId: 'sky', isForGood: true });
    expect(kept()).toEqual([]);
    await install({}, other);
    expect(sky().outside!.origin.address).toContain(other.split('/').at(-1));
    expect([states(), kept()]).toEqual([{}, []]);
    expect(await fetchIt()).toContain('no-key');
  } finally {
    rmSync(other, { recursive: true });
  }
});

test('a version that came while the user typed does not get it', async () => {
  const which = { pluginId: 'sky', keyId: 'main' };
  const { hash } = sky().outside!;
  const { binding } = await client.ask('bindPluginKey', { ...which, hash });
  await install({ version: '2.0', keys: [{ id: 'main', host: 'b.example.com', header: 'X-Key' }] });
  expect(await client.request('bindPluginKey', { ...which, hash })).toMatchObject({ problem: { code: 'too-late' } });
  expect(await client.request('putPluginKey', { ...which, binding, key: KEY, sealed: 'x' })).toMatchObject({ problem: { code: 'too-late' } });
  expect(states()).toEqual({});
});

test('a file that somebody changed gives a key to nobody', async () => {
  await give();
  client.close();
  stop();
  // The key of one site is moved to another.
  const [one] = kept();
  const place = join(folder, 'plugin-keys.json');
  const { binding } = one!;
  await start();
  client = await online(new TestClient());
  await install({ version: '2.0', keys: [{ id: 'main', host: 'b.example.com', header: 'X-Key' }] });
  await give('sk-for-the-other');
  client.close();
  stop();
  const [now] = kept();
  expect(now!.binding).not.toBe(binding);
  writeFileSync(place, JSON.stringify([{ ...now, sealed: one!.sealed }]));
  await start();
  client = await online(new TestClient());
  await openAll();
  expect([states(), kept()]).toEqual([{}, []]);
  expect(await fetchIt()).toContain('no-key');

  client.close();
  stop();
  writeFileSync(place, 'not JSON');
  await start();
  client = await online(new TestClient());
  expect(states()).toEqual({});
  await give();
  expect(states().main!.state).toBe('there');
});

test('sending something with a key needs a click of the user, for a plugin of any version', async () => {
  await give();
  await fetchIt({ url: '/', key: 'main', method: 'HEAD' });
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) expect(await fetchIt({ url: '/', key: 'main', method })).toBe('no-access: Puffin only sends something with your key after you did something.');
  expect(asked).toHaveBeenCalledTimes(1);
  expect(await fetchIt({ url: '/secret?a=b', key: 'main', method: 'POST', body: 'hello' }, true)).toBe('fine');
  // Without a key it is not in the name of the user.
  expect(await fetchIt({ url: 'https://b.example.com/', method: 'POST' })).toBe('fine');
  expect((await client.ask('listDone', {})).all.filter(({ what }) => what === 'send')).toMatchObject([
    { by: 'user', about: 'Sky: POST to api.example.com', facts: ['You clicked or typed in its panel.', 'It went with your key for api.example.com.', 'api.example.com took it.'] },
  ]);
});
