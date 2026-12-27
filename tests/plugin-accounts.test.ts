import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { TIMES } from '../src/engine/plugin-accounts.ts';
import type { GivenAccount } from '../src/protocol/index.ts';
import { eventually, folder, online, openTrusted, start, stop, TestClient } from './engine-client.ts';
import { signInServer, type SignInServer } from './sign-in-server.ts';

// Accounts that the user signs in to for plugins, from the page of the plugin to the request. All of it goes over a real
// connection to a server on this computer, which has the names of the sites. What the app does is done here, as it does it.

const net = vi.hoisted((): { way?: Parameters<typeof import('../src/engine/plugin-net.ts').askToken>[2] } => ({}));
vi.mock('../src/engine/plugin-net.ts', async (original) => {
  const real = await original<typeof import('../src/engine/plugin-net.ts')>();
  return { ...real, askSite: ((...[asked, hosts, name, stopped, keys]) => real.askSite(asked, hosts, name, stopped, keys, net.way)) as typeof real.askSite, askToken: ((address, form) => real.askToken(address, form, net.way)) as typeof real.askToken };
});

/** Made up. */
const CLIENT = '11111111-2222-4333-8444-555555555555';
const TENANT = 'contoso.example';
const MICROSOFT = {
  id: 'teams', name: 'Microsoft Teams',
  authorize: 'https://login.microsoftonline.com/{tenant}/oauth2/v2.0/authorize', token: 'https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token',
  fill: [{ id: 'tenant', name: 'Tenant', hint: '' }], scopes: ['offline_access', 'User.Read', 'Chat.ReadWrite'], hosts: ['graph.microsoft.com'],
};
const OTHER = { id: 'notes', name: 'Notes', authorize: 'https://login.example.com/authorize', token: 'https://login.example.com/token', client: 'my-app', scopes: ['openid', 'offline_access', 'notes.read'], hosts: ['api.example.com'] };
const PLUGIN = { id: 'sky', name: 'Sky', description: '', version: '1.0', api: 1, needs: '1.2', permissions: [{ right: 'network', hosts: ['graph.microsoft.com', 'api.example.com'] }], accounts: [MICROSOFT, OTHER] };
const usual = { ...TIMES };
let site: SignInServer;
let client: TestClient;
let source: string;

beforeAll(async () => {
  site = await signInServer();
  net.way = site.way;
});
afterAll(() => site.close());
beforeEach(async () => {
  Object.assign(site, { lasts: 3600, scope: null, isStrict: true, instead: null, service: null, idToken: null });
  site.asked.length = site.seen.length = 0;
  source = mkdtempSync(join(tmpdir(), 'puffin-accounts-'));
  client = await online();
  await install();
});
afterEach(() => {
  Object.assign(TIMES, usual);
  rmSync(source, { recursive: true, force: true });
});

async function install(change: object = {}, from = source) {
  writeFileSync(join(from, 'plugin.json'), JSON.stringify({ ...PLUGIN, ...change }));
  const { proposal } = await client.ask('lookAtPlugin', { from });
  if (!proposal.mayInstall) throw new Error(proposal.findings.map(({ where, message }) => `${where}: ${message}`).join('\n'));
  await client.ask('installPlugin', { proposalId: proposal.id });
}
const sky = () => client.state.plugins.find(({ id }) => id === 'sky')!.outside!;
const state = (id = 'teams'): GivenAccount => sky().accounts[id]!;
const isNow = (what: GivenAccount['state'], id = 'teams') => eventually(() => expect(state(id).state).toBe(what));
/** Not a real one: it only does not look like the key. */
const seal = (text: string) => Buffer.from(text).toString('hex');
const which = (accountId: string) => ({ pluginId: 'sky', accountId });
const fill = (filled: Record<string, string> = { client: CLIENT, tenant: TENANT }, isPlain = false) => client.request('setPluginAccount', { ...which('teams'), hash: sky().hash, filled, isPlain });

/** As the app does it. */
async function begin(id = 'teams', port = 50_000) {
  const { signInId, address, toSeal } = await client.ask('beginPluginSignIn', { ...which(id), hash: sky().hash, port });
  return { address, signInId, back: async (to: string) => (await client.ask('answerPluginSignIn', { signInId, address: to, sealed: seal(toSeal) })).isIt };
}
async function signIn(id = 'teams', isPlain = false) {
  if (id === 'teams') await fill(undefined, isPlain);
  const { address, back } = await begin(id);
  expect(await back(site.browse(address))).toBe(true);
  await isNow('in', id);
}
async function openAll(open: (sealed: string) => string | null = (sealed) => Buffer.from(sealed, 'hex').toString()) {
  const { accounts } = await client.ask('closedPluginAccounts', {});
  await client.ask('openPluginAccounts', { accounts: accounts.map((one) => ({ ...one, text: open(one.sealed) })) });
}
async function again() {
  client.close();
  stop();
  await start();
  client = await online(new TestClient());
}
const URLS = { teams: 'https://graph.microsoft.com/v1.0/me/chats', notes: 'https://api.example.com/notes' };
async function fetchIt(given: object = {}, byUser?: boolean) {
  const projectId = await openTrusted(client, folder);
  const reply = await client.request('callPlugin', { pluginId: 'puffin', name: 'fetch', params: { url: URLS.teams, account: 'teams', ...given }, from: { pluginId: 'sky', hash: sky().hash, projectId, chatId: null }, ...(byUser && { byUser }) });
  return reply.ok ? (reply.value.value as { body: string }).body : `${reply.problem.code}: ${reply.problem.message}`;
}
const place = () => join(folder, 'plugin-accounts.json');
const kept = () => JSON.parse(readFileSync(place(), 'utf8')) as { accountId: string; binding: string; secret: { sealed: string; iv: string; data: string } | null }[];
/** All tokens that the site gave. */
const tokens = () => [...site.live, ...site.asked.flatMap((form) => [form.get('refresh_token'), form.get('code'), form.get('code_verifier')])].filter((one): one is string => one !== null);

describe.each([['the address with the site in it', false, 'http://localhost:50000/login.microsoftonline.com'], ['plain http://localhost', true, 'http://localhost:50000']])('signing in with %s', (_, isPlain, redirect) => {
  test('goes in exactly the form that Microsoft takes, and the token goes along to the site of the plugin alone', async () => {
    expect(state()).toMatchObject({ state: 'fill', isPlain: false, filled: {} });
    expect(await fetchIt()).toBe('no-account: Sky needs you to sign in to Microsoft Teams.');
    expect(await fill(undefined, isPlain)).toMatchObject({ ok: true });
    expect(state()).toMatchObject({ state: 'out', isPlain, filled: { client: CLIENT, tenant: TENANT } });
    const { address, back } = await begin();
    await isNow('signing-in');
    const url = new URL(address);
    expect(url.origin + url.pathname).toBe(`https://login.microsoftonline.com/${TENANT}/oauth2/v2.0/authorize`);
    expect(Object.fromEntries(url.searchParams)).toEqual({ client_id: CLIENT, response_type: 'code', response_mode: 'query', redirect_uri: redirect, scope: 'offline_access User.Read Chat.ReadWrite', prompt: 'select_account', code_challenge_method: 'S256', state: expect.stringMatching(/^[\w-]{43}$/) as string, code_challenge: expect.stringMatching(/^[\w-]{43}$/) as string });
    expect(await back(site.browse(address))).toBe(true);
    await isNow('in');
    const [form] = site.asked;
    expect(Object.fromEntries(form!)).toEqual({ grant_type: 'authorization_code', client_id: CLIENT, scope: 'offline_access User.Read Chat.ReadWrite', code: expect.any(String) as string, redirect_uri: redirect, code_verifier: expect.stringMatching(/^[\w-]{43}$/) as string });
    expect(form!.headers).not.toHaveProperty('origin');
    expect(state()).toMatchObject({ as: null, problem: null, more: [] });

    expect(await fetchIt()).toBe('fine');
    expect(site.seen).toMatchObject([{ host: expect.stringMatching(/^graph\.microsoft\.com/) as string, url: '/v1.0/me/chats' }]);
    expect(site.live.has(site.seen[0]!.headers.authorization!.slice(7))).toBe(true);
    // Not to another site, also when the plugin may ask that one, and not in another way.
    expect(await fetchIt({ url: URLS.notes })).toContain('Your account Microsoft Teams is not for api.example.com');
    expect(await fetchIt({ account: 'none' })).toContain('did not ask for an account “none”');
    expect(await fetchIt({ url: '/v1.0/me' })).toContain('is not for this address');
    expect(await fetchIt({ headers: { Authorization: 'x' } })).toContain('cannot send the header');
    expect(await fetchIt({ account: null })).toBe('no');
    expect(site.seen.at(-1)!.headers).not.toHaveProperty('authorization');
    expect(site.seen).toHaveLength(2);

    // Nobody sees a token, on the disk neither, and what is there opens only with what the app has.
    const files = readdirSync(folder, { recursive: true, withFileTypes: true }).filter((one) => one.isFile()).map((one) => join(one.parentPath, one.name));
    for (const token of tokens()) {
      expect(JSON.stringify(client.messages)).not.toContain(token);
      expect(files.filter((one) => readFileSync(one).includes(token))).toEqual([]);
    }
    expect(statSync(place()).mode & 0o777).toBe(0o600);
  });

  test('a token that a service says back is taken out of what the plugin gets, also an earlier one', async () => {
    await signIn('teams', isPlain);
    site.lasts = 60;
    site.service = (_, response, token) => response.end(`you are ${token} and ${encodeURIComponent(token)}`);
    expect(await fetchIt()).toBe('you are [key] and [key]');
    const first = site.seen[0]!.headers.authorization!.slice(7);
    await client.ask('signOutPlugin', which('teams'));
    await signIn('teams', isPlain); // It is over in a minute, so each request renews it.
    await fetchIt();
    const old = site.seen.at(-1)!.headers.authorization!.slice(7);
    site.service = (_, response) => response.end(`earlier ${old}`);
    expect(await fetchIt()).toBe('earlier [key]');
    expect(old).not.toBe(first);
  });
});

test('only the right answer counts, once, and any other one leaves the sign-in as it is', async () => {
  await fill();
  const { address, back } = await begin();
  const right = site.browse(address);
  const wrong: [string, (url: URL) => void][] = [
    ['state', (url) => url.searchParams.set('state', 'x'.repeat(43))],
    ['no state', (url) => url.searchParams.delete('state')],
    ['two states', (url) => url.searchParams.append('state', url.searchParams.get('state')!)],
    ['two codes', (url) => url.searchParams.append('code', 'x')],
    ['path', (url) => (url.pathname = '/')],
    ['longer path', (url) => (url.pathname += '/x')],
    ['port', (url) => (url.port = '50001')],
    ['host', (url) => (url.hostname = 'example.com')],
    ['127.0.0.1', (url) => (url.hostname = '127.0.0.1')],
    ['https', (url) => (url.protocol = 'https:')],
    ['another site says who it is', (url) => url.searchParams.set('iss', 'https://login.example.com')],
    ['error of nobody', (url) => (url.search = '?error=access_denied')],
  ];
  for (const [name, change] of wrong) {
    const url = new URL(right);
    change(url);
    expect([name, await back(url.href)]).toEqual([name, false]);
  }
  for (const text of ['', 'x', 'http://localhost']) expect(await back(text)).toBe(false);
  expect(site.asked).toEqual([]);
  expect(state().state).toBe('signing-in');
  const [first, second] = await Promise.all([back(right), back(right)]);
  expect([first, second]).toEqual([true, false]);
  await isNow('in');
  expect(site.asked).toHaveLength(1);
  expect(await back(right)).toBe(false);
});

test('a refusal is said in words of Puffin, with a code that has a known form', async () => {
  await fill();
  const said = async (query: string) => {
    const { address, back } = await begin();
    const url = new URL(site.browse(address));
    url.searchParams.delete('code');
    for (const [name, value] of new URLSearchParams(query)) url.searchParams.set(name, value);
    expect(await back(url.href)).toBe(true);
    await isNow('out');
    return state().problem;
  };
  expect(await said('error=access_denied&error_description=Call+0900+now')).toEqual({ kind: 'refused', code: 'access_denied' });
  expect(await said('error=access_denied&error_description=AADSTS90094%3A+An+admin')).toEqual({ kind: 'admin', code: 'AADSTS90094' });
  expect(await said('error=consent_required')).toEqual({ kind: 'admin', code: 'consent_required' });
  expect(await said('error=Call+0900+now')).toEqual({ kind: 'refused', code: null });
  expect(JSON.stringify(client.messages)).not.toContain('0900');
  site.instead = (_, response) => (response.writeHead(400).end('{"error":"invalid_grant","error_description":"AADSTS54005: again"}'), true);
  const { address, back } = await begin();
  await back(site.browse(address));
  await isNow('out');
  expect(state().problem).toEqual({ kind: 'refused', code: 'AADSTS54005' });
  site.instead = (_, response) => (response.writeHead(302, { location: 'https://api.example.com/token' }).end(), true);
  const next = await begin();
  await next.back(site.browse(next.address));
  await isNow('out');
  expect([state().problem, site.seen]).toEqual([{ kind: 'failed', code: null }, []]); // It is not sent on to another site.
});

test('one at a time, and it ends with Cancel, with the window and after a while', async () => {
  TIMES.longest = 300;
  await fill();
  const first = await begin();
  expect(await client.request('beginPluginSignIn', { ...which('notes'), hash: sky().hash, port: 50_001 })).toMatchObject({ problem: { code: 'busy' } });
  await client.ask('cancelPluginSignIn', { signInId: first.signInId });
  expect(state()).toMatchObject({ state: 'out', problem: null });
  expect(await first.back(site.browse(first.address))).toBe(false);
  await begin();
  await eventually(() => expect(state()).toMatchObject({ state: 'out', problem: { kind: 'late' } }));
  TIMES.longest = usual.longest;
  const other = await online(new TestClient());
  await other.ask('beginPluginSignIn', { ...which('teams'), hash: sky().hash, port: 50_000 });
  await isNow('signing-in');
  other.close();
  await isNow('out');
  expect(site.asked).toEqual([]);
});

test('Cancel, Sign out and an update keep nothing of a sign-in that is on its way', async () => {
  await fill();
  for (const end of [(signInId: string) => client.ask('cancelPluginSignIn', { signInId }), () => client.ask('signOutPlugin', which('teams')), () => install({ version: '2.0', accounts: [{ ...MICROSOFT, scopes: ['User.Read'] }] })]) {
    let go = () => {};
    const waits = new Promise<void>((done) => (go = done));
    site.instead = async () => (await waits, false);
    const { address, back, signInId } = await begin();
    const count = site.asked.length;
    expect(await back(site.browse(address))).toBe(true);
    await eventually(() => expect(site.asked).toHaveLength(count + 1));
    await end(signInId);
    go();
    await new Promise((done) => setTimeout(done, 100));
    expect([state().state, readdirSync(folder).includes('plugin-accounts.json') ? kept() : []]).toEqual(['out', []]);
  }
});

test('it renews once for all that wait, stores the new pair before it uses it, and goes on after a restart', async () => {
  await signIn();
  site.asked.length = 0;
  site.lasts = 3600;
  await again();
  expect(state().state).toBe('locked');
  const waiting = fetchIt();
  await new Promise((done) => setTimeout(done, 200)); // The app takes its time.
  expect(site.seen).toEqual([]);
  await openAll();
  expect(await waiting).toBe('fine');
  expect(site.asked).toEqual([]);

  await client.ask('signOutPlugin', which('teams'));
  site.lasts = 60;
  await signIn();
  site.asked.length = 0;
  site.lasts = 3600;
  const before = kept()[0]!.secret!;
  let atUse = '';
  site.service = (_, response, token) => {
    atUse ||= kept()[0]!.secret!.data;
    response.writeHead(site.live.has(token) ? 200 : 401).end('fine');
  };
  expect(await Promise.all([fetchIt(), fetchIt(), fetchIt()])).toEqual(['fine', 'fine', 'fine']);
  expect(site.asked.map((form) => [...form.keys()].sort())).toEqual([['client_id', 'grant_type', 'refresh_token', 'scope']]);
  const after = kept()[0]!.secret!;
  expect(atUse).toBe(after.data);
  expect(after.sealed).toBe(before.sealed);
  // The same key, so never the same IV.
  expect([after.iv === before.iv, Buffer.from(after.iv, 'base64').length]).toEqual([false, 12]);
  await again();
  await openAll();
  expect(await fetchIt()).toBe('fine');
});

test('a site that does not renew it means signing in again, and one that is away does not', async () => {
  TIMES.again = 200;
  site.lasts = 1; // Over at once, so nothing goes without a new one.
  await signIn();
  await new Promise((done) => setTimeout(done, 1100));
  site.asked.length = 0;
  site.instead = (_, response) => (response.writeHead(503).end('{}'), true);
  expect(await fetchIt()).toContain('login.microsoftonline.com did not renew your sign-in just now');
  expect(await fetchIt()).toContain('did not renew'); // It waits before it asks again.
  expect(site.asked).toHaveLength(1);
  expect(state().state).toBe('in');
  await new Promise((done) => setTimeout(done, 250));
  site.instead = null;
  site.lasts = 3600;
  expect(await fetchIt()).toBe('fine');

  await client.ask('signOutPlugin', which('teams'));
  site.lasts = 60;
  await signIn();
  site.asked.length = 0;
  site.instead = (_, response) => (response.writeHead(400).end('{"error":"interaction_required","error_description":"AADSTS50076: more"}'), true);
  expect(await fetchIt()).toBe('no-account: Sign in to Microsoft Teams again: it did not renew your sign-in.');
  expect(await fetchIt()).toContain('Sign in to Microsoft Teams again');
  expect(site.asked).toHaveLength(1);
  expect(state()).toMatchObject({ state: 'again', problem: { code: 'AADSTS50076' } });
  expect(kept()).toMatchObject([{ secret: null }]);
  site.instead = null;
  await signIn();
  expect(state()).toMatchObject({ state: 'in', problem: null });
});

test('a token that the service refuses is renewed once, and the request goes once more', async () => {
  await signIn();
  site.asked.length = 0;
  site.live.clear();
  expect(await fetchIt()).toBe('fine');
  expect([site.asked.length, site.seen.length]).toEqual([1, 2]);
  site.live.clear();
  expect(await fetchIt()).toBe('no'); // Not again within a minute.
  expect([site.asked.length, site.seen.length]).toEqual([1, 3]);
  TIMES.refused = 0;
  site.service = (_, response) => response.writeHead(401).end('never');
  expect(await fetchIt()).toBe('never');
  expect([site.asked.length, site.seen.length]).toEqual([2, 5]);
});

test('a renewal that was on its way when the user signed out writes nothing', async () => {
  site.lasts = 1;
  await signIn();
  await new Promise((done) => setTimeout(done, 1100));
  let go = () => {};
  const waits = new Promise<void>((done) => (go = done));
  site.instead = async () => (await waits, false);
  const count = site.asked.length;
  const asking = fetchIt();
  await eventually(() => expect(site.asked).toHaveLength(count + 1));
  await client.ask('signOutPlugin', which('teams'));
  go();
  expect(await asking).toContain('no-account');
  expect([kept(), state().state, site.seen]).toEqual([[], 'out', []]);

  // Also when they signed in again meanwhile: what comes is for the one before.
  await signIn();
  await new Promise((done) => setTimeout(done, 1100));
  let goOn = () => {};
  const waitsToo = new Promise<void>((done) => (goOn = done));
  site.instead = async (form) => (form.get('grant_type') === 'refresh_token' && (await waitsToo), false);
  const before = site.asked.length;
  const late = fetchIt();
  await eventually(() => expect(site.asked).toHaveLength(before + 1));
  await client.ask('signOutPlugin', which('teams'));
  site.lasts = 3600;
  await signIn();
  const mine = kept();
  goOn();
  expect(await late).toContain('no-account');
  expect(kept()).toEqual(mine);
  expect(await fetchIt()).toBe('fine');
});

test('when the disk does not take a new pair nothing goes, and it is not lost', async () => {
  site.lasts = 1;
  await signIn();
  await new Promise((done) => setTimeout(done, 1100));
  site.lasts = 3600;
  mkdirSync(`${place()}.part`); // So it cannot be written beside it.
  const count = site.asked.length;
  expect(await fetchIt()).toContain('could not save your renewed sign-in');
  expect(await fetchIt()).toContain('could not save your renewed sign-in');
  expect([site.asked.length, site.seen.length]).toEqual([count + 1, 0]);
  rmSync(`${place()}.part`, { recursive: true });
  expect(await fetchIt()).toBe('fine');
  expect(site.asked).toHaveLength(count + 1);
});

test.each([['still takes the old one', false], ['withdrew the old one', true]])('after a crash halfway a renewal, with a site that %s', async (_, isStrict) => {
  site.isStrict = isStrict;
  site.lasts = 1;
  await signIn();
  const old = readFileSync(place());
  await new Promise((done) => setTimeout(done, 1100));
  site.lasts = 3600;
  expect(await fetchIt()).toBe('fine');
  client.close();
  stop();
  writeFileSync(place(), old); // The new pair never got to the disk.
  await start();
  client = await online(new TestClient());
  await openAll();
  expect(await fetchIt()).toBe(isStrict ? 'no-account: Sign in to Microsoft Teams again: it did not renew your sign-in.' : 'fine');
});

test('a Keychain that stays shut is said, and a file that somebody changed opens for nobody', async () => {
  await signIn();
  await signIn('notes');
  await again();
  await openAll(() => null);
  expect(state().state).toBe('lost');
  expect(await fetchIt()).toContain('The keychain of this Mac did not open');
  await openAll();
  expect(await fetchIt()).toBe('fine');
  client.close();
  stop();
  const all = kept();
  const [teams, notes] = ['teams', 'notes'].map((id) => all.find(({ accountId }) => accountId === id)!);
  writeFileSync(place(), JSON.stringify([{ ...teams, secret: notes!.secret }, { ...notes, secret: { ...notes!.secret, iv: teams!.secret!.iv } }]));
  await start();
  client = await online(new TestClient());
  await openAll();
  expect([state().state, state('notes').state, kept()]).toEqual(['out', 'out', []]);
  client.close();
  stop();
  writeFileSync(place(), 'not JSON');
  chmodSync(place(), 0o600);
  await start();
  client = await online(new TestClient());
  await signIn();
});

test('an update that changes anything of the sign-in deletes it, and so do another ID and Remove', async () => {
  await signIn();
  await install({ version: '1.1', description: 'Better.' });
  expect(state().state).toBe('in');
  const changes = [{ scopes: ['offline_access', 'User.Read'] }, { hosts: ['graph.microsoft.com', 'api.example.com'] }, { parameters: { domain_hint: 'x' } }, { authorize: MICROSOFT.authorize.replace('v2.0', 'v3.0') }, { loopback: '127.0.0.1' }];
  for (const change of changes) {
    await install({ version: '2.0', accounts: [{ ...MICROSOFT, ...change }, OTHER] });
    expect([change, state().state, kept()]).toEqual([change, 'out', []]);
    await install({ version: '1.1' });
    expect(state().state).toBe('out');
    await signIn();
  }
  await fill({ client: CLIENT.replace('1', '2'), tenant: TENANT });
  expect([state().state, kept()]).toEqual(['out', []]);
  await signIn('teams', true);
  // The choice for the plain address goes with what made it possible.
  await install({ version: '3.0', accounts: [{ ...MICROSOFT, client: CLIENT }, OTHER] });
  expect(state()).toMatchObject({ state: 'out', isPlain: false, filled: { tenant: TENANT } });
  await install({ version: '1.1' });
  expect(state()).toMatchObject({ state: 'fill', isPlain: false });
  await signIn();
  await client.ask('removePlugin', { pluginId: 'sky' });
  expect(kept()).toEqual([]);
  await client.ask('undoRemovePlugin', { pluginId: 'sky' });
  expect(state()).toMatchObject({ state: 'out', filled: { client: CLIENT } });
  await client.ask('removePlugin', { pluginId: 'sky', isForGood: true });
  await install();
  expect(state()).toMatchObject({ state: 'fill', filled: {} });
});

test('what the user fills in changes only its own part, and an app of Microsoft itself is refused', async () => {
  for (const tenant of ['a/b', '..', '.', 'a?b', 'a#b', '%2e%2e', 'a b', 'x@y', '', '\\', '{tenant}', `a\u202Eb`]) expect([tenant, await fill({ client: CLIENT, tenant })]).toEqual([tenant, expect.objectContaining({ ok: false })]);
  // Azure CLI, Azure PowerShell, Office, Visual Studio and Graph Explorer, also in capitals.
  for (const known of ['04b07795-8ddb-461a-bbee-02f9e1bf7b46', '1950a258-227b-4e31-a9cf-717495945fc2', 'd3590ed6-52b3-4102-aeff-aad2292ab01c', '04F0C124-F2BC-4F59-8241-BF6DF9866BBD', 'de8bc8b5-d9f9-48b1-a8ad-b748da725064']) {
    for (const isPlain of [true, false]) expect([known, await fill({ client: known, tenant: TENANT }, isPlain)]).toEqual([known, expect.objectContaining({ problem: expect.objectContaining({ message: expect.stringContaining('an app of Microsoft itself') as string }) as object })]);
  }
  expect(await fill({ client: CLIENT, tenant: TENANT, redirect_uri: 'x' })).toMatchObject({ problem: { message: 'Sky has no such field.' } });
  expect(await client.request('setPluginAccount', { ...which('notes'), hash: sky().hash, filled: {}, isPlain: true })).toMatchObject({ ok: false });
  expect(await client.request('setPluginAccount', { ...which('teams'), hash: 'old', filled: {}, isPlain: false })).toMatchObject({ problem: { code: 'too-late' } });
  expect(await client.request('beginPluginSignIn', { ...which('teams'), hash: sky().hash, port: 50_000 })).toMatchObject({ problem: { message: 'Fill in the fields above first.' } });
});

test('with whom stands there only when the token site itself said it, for this sign-in', async () => {
  const good = { iss: 'https://login.example.com/x', aud: 'my-app', exp: Date.now() / 1000 + 600, preferred_username: 'robin@example.com' };
  const who = async (change: object | null) => {
    site.idToken = change && ((nonce) => ({ ...good, nonce, ...change }));
    await signIn('notes');
    const { as } = state('notes');
    await client.ask('signOutPlugin', which('notes'));
    return as;
  };
  expect(await who({})).toBe('robin@example.com');
  for (const change of [null, { nonce: 'x' }, { nonce: undefined }, { aud: 'other' }, { aud: ['my-app', 'other'] }, { exp: 1 }, { exp: 'later' }, { iss: 'https://login.example.com.evil.example' }, { iss: undefined }, { preferred_username: 'a\u202Eb' }, { preferred_username: ' ' }]) expect([change, await who(change)]).toEqual([change, null]);
  // The token comes from elsewhere, so nobody there can say who signed in here.
  await install({ version: '2.0', accounts: [{ ...OTHER, token: 'https://tokens.example.com/token' }] });
  expect(await who({})).toBeNull();
});

test('scopes that nobody asked for are said', async () => {
  site.scope = 'https://graph.microsoft.com/User.Read https://graph.microsoft.com/Chat.ReadWrite https://graph.microsoft.com/Mail.Send openid profile';
  await signIn();
  expect(state().more).toEqual(['https://graph.microsoft.com/Mail.Send']);
});

test('sending something needs a click of the user, is written down, and reading does not', async () => {
  await signIn();
  const REFUSED = 'no-access: Puffin only sends something with your account after you did something.';
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) expect([method, await fetchIt({ method })]).toEqual([method, REFUSED]);
  expect(site.seen).toEqual([]);
  expect(await fetchIt({ method: 'HEAD' })).toBe('');
  expect((await client.ask('listDone', {})).all).toEqual([]);
  expect(await fetchIt({ method: 'POST', body: '{}' }, true)).toBe('fine');
  expect((await client.ask('listDone', {})).all).toMatchObject([{ what: 'send', by: 'user', about: 'Sky: POST to graph.microsoft.com', facts: ['You clicked or typed in its panel.', 'It went with your account Microsoft Teams.', 'graph.microsoft.com took it.'] }]);
  site.service = (_, response) => response.writeHead(403).end();
  await fetchIt({ method: 'POST' }, true);
  expect((await client.ask('listDone', {})).all).toHaveLength(1); // Nothing was done.
  site.service = (request) => request.socket.destroy();
  expect(await fetchIt({ method: 'POST' }, true)).toContain('command-failed');
  expect((await client.ask('listDone', {})).all[0]!.facts.at(-1)).toBe('Puffin does not know whether graph.microsoft.com took it.');
  // Without an account it is as it was, whatever version the plugin says it is for.
  expect(await fetchIt({ method: 'POST', account: null })).toContain('command-failed');
  await install({ version: '0.9', needs: '1.0' });
  expect(await fetchIt({ method: 'POST' })).toBe(REFUSED);
});
