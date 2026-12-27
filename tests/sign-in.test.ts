import { expect, test } from 'vitest';
import { answerIn, formForCode, sitesOf, start, tokensIn, type Chosen } from '../src/engine/sign-in.ts';
import { Account, comesBackTo, goesWith, mayBePlain, onlyReadsWith, sendsAsUser } from '../src/protocol/index.ts';

// The parts of a sign-in for which no server is needed. The whole of it is in plugin-accounts.test.ts.

const about = { id: 'teams', name: 'Teams', authorize: 'https://login.microsoftonline.com/{tenant}/authorize', token: 'https://login.microsoftonline.com/{tenant}/token', fill: [{ id: 'tenant', name: 'Tenant' }], scopes: ['User.Read'], hosts: ['graph.microsoft.com'] };
const account = (change: object = {}) => Account.parse({ ...about, ...change });
const chosen = (change: object = {}, more: Partial<Chosen> = {}): Chosen => ({ account: account(change), filled: { tenant: 'contoso.example', client: 'my-app' }, isPlain: false, ...more });

test('what only Puffin fills in is refused again when the request is made, also when the checker let it through', () => {
  for (const name of ['state', 'client_id', 'redirect_uri', 'code_challenge', 'response_type', 'grant_type', 'nonce', 'scope', 'code_verifier', 'code_challenge_method']) {
    const { account: good, ...rest } = chosen();
    for (const written of [name, name.toUpperCase(), name.replaceAll('_', '%5F'), `${name}[]`]) expect(() => start({ ...rest, account: { ...good, parameters: { [written]: 'x' } } }, 50_000)).toThrow('A plugin cannot fill in');
  }
  for (const tenant of ['a/b', '..', 'a?state=x', 'a#b', '%2e%2e', '']) for (const [make] of [[() => start(chosen({}, { filled: { client: 'my-app', tenant } }), 50_000)], [() => sitesOf(chosen({}, { filled: { client: 'my-app', tenant } })).token]] as const) expect(make).toThrow('does not fit in its address');
  expect(() => start(chosen({}, { filled: { tenant: 'x' } }), 50_000)).toThrow('Fill in the ID of your app');
  const { address, state } = start(chosen({ parameters: { domain_hint: 'contoso' } }), 50_000);
  expect(new URL(address).searchParams.getAll('state')).toEqual([state]);
  expect(new URL(address).searchParams.get('domain_hint')).toBe('contoso');
});

test('the address to come back to has all sites in it, and only at Microsoft, with an ID that the user typed, it can be plain', () => {
  expect([false, true].map((isPlain) => comesBackTo(account(), isPlain, 50_000))).toEqual(['http://localhost:50000/login.microsoftonline.com', 'http://localhost:50000']);
  expect(comesBackTo(account({ loopback: '127.0.0.1' }), false)).toBe('http://127.0.0.1/login.microsoftonline.com');
  for (const change of [{ client: 'x' }, { token: 'https://login.example.com/{tenant}/token' }, { authorize: 'https://login.example.com/{tenant}/authorize' }, { authorize: 'https://login.example.com/{tenant}/a', token: 'https://login.example.com/{tenant}/t' }]) {
    expect([change, mayBePlain(account(change))]).toEqual([change, false]);
    expect(comesBackTo(account(change), true, 50_000)).toContain('50000/login.');
  }
  expect(comesBackTo(account({ token: 'https://login.example.com/{tenant}/token' }), false)).toBe('http://localhost/login.microsoftonline.com/login.example.com');
  // An answer on the plain address never fits a sign-in with a path, and the other way round.
  const [plain, usual] = [start(chosen({}, { isPlain: true }), 50_000), start(chosen(), 50_000)];
  expect(answerIn(`http://localhost:50000/?code=x&state=${usual.state}`, usual, account())).toBeNull();
  expect(answerIn(`http://localhost:50000/login.microsoftonline.com?code=x&state=${plain.state}`, plain, account())).toBeNull();
  expect(answerIn(`http://localhost:50000/?code=x&state=${plain.state}`, plain, account())).toEqual({ code: 'x' });
  expect(formForCode(chosen({}, { isPlain: true }), plain, 'x').redirect_uri).toBe('http://localhost:50000');
});

test('a token has to be one that can go in a header, and anything odd is no answer', () => {
  const good = { access_token: 'access-token', refresh_token: 'refresh-token', token_type: 'bearer', expires_in: '3600' };
  const get = (change: object, status = 200) => tokensIn({ status, body: JSON.stringify({ ...good, ...change }) }, chosen(), null, 0);
  expect(get({})).toEqual({ access: 'access-token', refresh: 'refresh-token', endsAt: 3_600_000, more: [], as: null });
  expect(get({ refresh_token: undefined, expires_in: undefined })).toMatchObject({ refresh: null, endsAt: null });
  for (const change of [{ access_token: 'a b c d e f' }, { access_token: 'x\r\nHost: evil' }, { access_token: 'short' }, { access_token: 7 }, { token_type: 'mac' }, { token_type: undefined }, { refresh_token: 'a\nb' }]) expect([change, get(change)]).toEqual([change, { kind: 'failed', code: null }]);
  for (const body of ['', '[]', 'null', '"x"', '<html>']) expect(tokensIn({ status: 200, body }, chosen(), null)).toEqual({ kind: 'failed', code: null });
  expect([get({}, 201), get({ error: 'invalid_grant' }, 500), get({ error: 'invalid_grant' }, 429), get({ error: 'temporarily_unavailable' }, 400)]).toEqual(Array(4).fill(expect.objectContaining({ kind: 'failed' })));
});

test('only what surely reads counts as reading, and only a site that is known to belong there goes unmarked', () => {
  for (const scope of ['openid', 'offline_access', 'User.Read', 'https://graph.microsoft.com/Chat.Read', 'User.ReadBasic.All', 'notes.read', 'https://www.googleapis.com/auth/drive.readonly']) expect([scope, onlyReadsWith({ scopes: [scope] })]).toEqual([scope, true]);
  for (const scope of ['Chat.ReadWrite', 'Mail.Send', 'https://graph.microsoft.com/.default', 'repo', 'admin', 'Thread', 'user_impersonation', 'spread', 'https://www.googleapis.com/auth/drive']) expect([scope, onlyReadsWith({ scopes: [scope] })]).toEqual([scope, false]);
  expect(onlyReadsWith({ scopes: ['User.Read'] }, ['Mail.Send'])).toBe(false);
  expect(['graph.microsoft.com', 'x.login.microsoftonline.com', 'microsoft.com', 'graph.microsoft.com.evil.example', 'evilgraph.microsoft.com'].map((host) => goesWith(account(), host))).toEqual([true, true, false, false, false]);
});

test('a request counts as sending in the name of the user unless it surely only asks', () => {
  for (const method of ['POST', 'PUT', 'DELETE', 'get', 7, null]) for (const one of [{ key: 'a' }, { account: 'a' }]) expect([method, sendsAsUser({ method, ...one })]).toEqual([method, true]);
  for (const given of [{}, { method: 'GET', key: 'a' }, { account: 'a' }, { method: 'HEAD', account: 'a' }, { method: 'POST' }, { method: 'POST', key: null, account: null }]) expect([given, sendsAsUser(given)]).toEqual([given, false]);
});
