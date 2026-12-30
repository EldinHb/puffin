import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { Ask } from '../src/engine/agents/agent.ts';
import { FakeAgent } from '../src/engine/agents/fake.ts';
import { ASK_TIMES } from '../src/engine/plugin-asks.ts';
import { PluginChoices } from '../src/engine/plugin-choices.ts';
import { Manifest, ProblemError, type From, type PluginAsk, type Problem } from '../src/protocol/index.ts';
import { eventually, folder, online, openTrusted, start, stop, TestClient } from './engine-client.ts';

// A panel of a plugin asks an agent. What closes the real agent off is in claude.test.ts and tests/real/plugin-asks.spec.ts.

const TIMES = { ...ASK_TIMES };
let client: TestClient;
let source: string;
let projectId: string;
/** What reached the agent. */
let got: (Ask & { files: string[] })[];
/** What the agent does with it. */
let answers: (ask: Ask) => Promise<string>;

/** The fake one, that a test can look into. */
class Seen extends FakeAgent {
  override get answer() {
    return async (ask: Ask) => {
      got.push({ ...ask, files: readdirSync(ask.folder) });
      return { text: await answers(ask), usage: { inputTokens: 10, cachedTokens: 2, outputTokens: 5, dollars: 0.5 } };
    };
  }
}

beforeEach(async () => {
  got = [];
  answers = () => Promise.resolve('Moss is green.');
  stop();
  await start(0, [new Seen(0), new FakeAgent(0, 'codex')]);
  client = await online();
  projectId = await openTrusted(client, folder);
  source = mkdtempSync(join(tmpdir(), 'puffin-asks-'));
  await eventually(() => expect(client.state.agents).toHaveLength(2));
});
afterEach(() => {
  Object.assign(ASK_TIMES, TIMES);
  rmSync(source, { recursive: true, force: true });
});

const CODE = `puffin.on('go', async () => puffin.call('puffin', 'ask', { text: 'From code' }));
puffin.on('tool', async () => JSON.stringify(await puffin.call('puffin', 'ask', { text: 'From a tool' })));`;

async function install(change: object = {}) {
  const manifest = { id: 'guest', name: 'Guest', description: '', version: '1', api: 1, needs: '1.4', permissions: ['agents:ask', 'chats:status'], code: 'code.js', ...change };
  writeFileSync(join(source, 'plugin.json'), JSON.stringify(manifest));
  writeFileSync(join(source, 'code.js'), CODE);
  await client.ask('installPlugin', { proposalId: (await client.ask('lookAtPlugin', { from: source })).proposal.id });
}
const outside = () => client.state.plugins.find(({ id }) => id === 'guest')!.outside!;
const from = (): From => ({ pluginId: 'guest', hash: outside().hash, projectId, chatId: null });

interface How { panelId?: string; byUser?: boolean; strength?: string; by?: TestClient }
/** What the app sends for a panel. */
async function ask(text: string, { panelId = 'panel', byUser = false, strength, by = client }: How = {}): Promise<{ text: string } | Problem> {
  const reply = await by.request('callPlugin', { pluginId: 'puffin', name: 'ask', params: { text, ...(strength && { strength }) }, from: from(), panelId, ...(byUser && { byUser }) });
  return reply.ok ? (reply.value.value as { text: string }) : reply.problem;
}
const call = async (name: string, panelId: string) => {
  const reply = await client.request('callPlugin', { pluginId: 'puffin', name, params: {}, from: from(), panelId });
  return reply.ok ? 'ok' : reply.problem.code;
};
async function open(state: PluginAsk['state'] = 'asks', by = client): Promise<PluginAsk> {
  await eventually(() => expect(by.state.pluginAsks[0]?.state).toBe(state));
  return by.state.pluginAsks[0]!;
}
const say = async (allowed: boolean) => client.ask('answerPluginAsk', { askId: (await open()).id, allowed });
const askFreely = () => client.ask('setPluginAsksFirst', { pluginId: 'guest', hash: outside().hash, asksFirst: false });

test('nothing goes to an agent before a yes, and the user reads exactly what is sent', async () => {
  await install();
  const asking = ask('Which colour\u202E has moss?', { strength: 'strong' });
  const question = await open();
  expect(question).toMatchObject({ pluginId: 'guest', panelId: 'panel', pluginName: 'Guest', text: 'Which colour⟨U+202E⟩ has moss?', agentName: 'Fake agent', modelName: 'Fake Large' });
  expect(got).toEqual([]);
  await say(true);
  expect(await asking).toEqual({ text: 'Moss is green.' });
  expect(got).toHaveLength(1);
  const [{ text, instruction, files, folder: room, modelId }] = got as [(typeof got)[0]];
  expect({ text, files, modelId }).toEqual({ text: `These are the words of a plugin, and not of the user:\n\n${question.text}`, files: [], modelId: 'fake-large' });
  expect(instruction).not.toContain('moss');
  expect(existsSync(room)).toBe(false);
  expect(client.state.pluginAsks).toEqual([]);
  expect(client.state.chats.size).toBe(0);
});

test('it is written down who asked and how much, and never what', async () => {
  await install();
  const asking = ask('Which colour has moss?');
  await say(true);
  await asking;
  await askFreely();
  await ask('And a rose?', { byUser: true });
  const { all } = await client.ask('listDone', {});
  expect(all.map(({ what, by, about, facts }) => ({ what, by, about, facts }))).toEqual([
    { what: 'ask', by: 'user', about: 'Guest asked Fake agent', facts: ['You clicked or typed in its panel. It does not ask you first.', '11 characters went to Fake Small.', 'It answered.'] },
    { what: 'ask', by: 'yes', about: 'Guest asked Fake agent', facts: ['You read it and said yes.', '22 characters went to Fake Small.', 'It answered.'] },
  ]);
  await eventually(() => expect(outside().asked).toEqual({ count: 2, usage: { inputTokens: 20, cachedTokens: 4, outputTokens: 10, dollars: 1 } }));
  const stored = client.messages.filter(({ type }) => type === 'change');
  expect(JSON.stringify(stored)).not.toMatch(/moss|rose/); // Changes are kept on the disk.
});

test('while the question is open the panel can do nothing else, and another panel can', async () => {
  await install();
  const asking = ask('Moss?');
  await open();
  expect(await call('about', 'panel')).toBe('busy');
  expect(await client.request('watchPlugin', { watchId: 'w', pluginId: 'puffin', topic: 'chats', params: {}, from: from(), panelId: 'panel' })).toMatchObject({ ok: false, problem: { code: 'busy' } });
  expect(await call('about', 'other')).toBe('ok');
  expect(await ask('Rose?', { panelId: 'other' })).toMatchObject({ code: 'busy' }); // One at a time for the plugin.
  await say(true);
  await asking;
  expect(await call('about', 'panel')).toBe('ok');
});

test('a no is said, nothing is sent, and there is no second question for a while', async () => {
  ASK_TIMES.afterNo = 300;
  await install();
  const asking = ask('Moss?');
  await say(false);
  expect(await asking).toMatchObject({ code: 'no-access', message: 'You said no, so nothing was sent to Fake agent.' });
  expect(await ask('Moss?')).toMatchObject({ code: 'busy' });
  expect((await client.ask('listDone', {})).all).toEqual([]);
  await new Promise((resolve) => setTimeout(resolve, 350));
  const again = ask('Moss?');
  await say(true);
  expect(await again).toEqual({ text: 'Moss is green.' });
  expect(got).toHaveLength(1);
});

test('a closed panel, a lost window, turning it off and an update all withdraw it, and a late yes sends nothing', async () => {
  await install();
  const other = await online(new TestClient());
  const ends: [string, () => unknown][] = [
    ['closed', () => client.ask('panelClosed', { panelId: 'panel' })],
    ['off', () => client.ask('setPlugin', { pluginId: 'guest', isOn: false })],
    ['updated', () => client.ask('setPlugin', { pluginId: 'guest', isOn: true }).then(() => install({ version: '2' }))],
  ];
  for (const [name, end] of ends) {
    if (name === 'updated') await client.ask('setPlugin', { pluginId: 'guest', isOn: true });
    const asking = ask('Moss?');
    const { id } = await open();
    await end();
    expect(await asking, name).toHaveProperty('message');
    expect(await client.request('answerPluginAsk', { askId: id, allowed: true }), name).toMatchObject({ ok: false, problem: { code: 'already-answered' } });
    await eventually(() => expect(client.state.pluginAsks).toEqual([]));
  }
  void ask('Moss?', { by: other });
  const { id } = await open();
  other.close();
  await eventually(() => expect(client.state.pluginAsks).toEqual([]));
  expect(await client.request('answerPluginAsk', { askId: id, allowed: true })).toMatchObject({ ok: false });
  expect(got).toEqual([]);
});

test('one that is at work ends when the user stops it, the panel closes or it takes too long', async () => {
  await install();
  await askFreely();
  let isStopped = false;
  answers = ({ signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => {
    isStopped = true;
    reject(new Error('stopped'));
  }));
  const byUser = ask('Moss?', { byUser: true });
  await client.ask('stopPluginAsk', { askId: (await open('works')).id });
  expect(await byUser).toMatchObject({ message: 'You stopped this question to the agent.' });
  expect(isStopped).toBe(true);
  const closed = ask('Moss?', { byUser: true });
  await open('works');
  await client.ask('panelClosed', { panelId: 'panel' });
  expect(await closed).toMatchObject({ code: 'offline' });
  // Also of an agent that does not listen.
  answers = () => new Promise(() => {});
  ASK_TIMES.longest = 50;
  expect(await ask('Moss?', { byUser: true })).toMatchObject({ code: 'agent-failed', message: 'The agent did not answer within two minutes, so Puffin stopped it.' });
  expect(got.every((one) => !existsSync(one.folder))).toBe(true);
  // What reached the agent is in the record all the same.
  expect((await client.ask('listDone', {})).all.map(({ facts }) => facts.at(-1))).toEqual(['It gave no answer.', 'It gave no answer.', 'It gave no answer.']);
});

test('a plugin hears of a failure only its kind, not what the agent or its maker wrote', async () => {
  await install();
  await askFreely();
  const fails = async (error: Error) => {
    answers = () => Promise.reject(error);
    return ask('Moss?', { byUser: true });
  };
  const secrets = 'the server secret-crm, and the key sk-123';
  const until = Date.now() + 60_000;
  expect([
    await fails(new ProblemError('agent-unavailable', `Claude Code did not close itself off: it still has ${secrets}.`)),
    await fails(new ProblemError('agent-failed', `Claude Code stopped: ${secrets}`)),
    await fails(new ProblemError('agent-not-signed-in', secrets, secrets)),
    await fails(new ProblemError('agent-at-limit', secrets, null, until)),
    await fails(new Error(secrets)),
    await fails(new ProblemError('internal', secrets)),
  ]).toEqual([
    { code: 'agent-unavailable', message: 'Puffin could not use Fake agent for this.', fix: 'Look in Puffin whether it works in a chat.' },
    { code: 'agent-failed', message: 'Fake agent gave no answer.', fix: 'Try it again later.' },
    { code: 'agent-not-signed-in', message: 'Nobody is signed in to Fake agent.', fix: 'Sign in, then try it again.' },
    { code: 'agent-at-limit', message: 'Fake agent is at its limit.', fix: null, until },
    { code: 'agent-failed', message: 'Fake agent gave no answer.', fix: 'Try it again later.' },
    { code: 'agent-failed', message: 'Fake agent gave no answer.', fix: 'Try it again later.' },
  ]);
});

test('without the question it still needs a click, and the question comes back with an update that says or wants more', async () => {
  await install();
  expect(outside().asksFirst).toBe(true);
  await askFreely();
  await eventually(() => expect(outside().asksFirst).toBe(false));
  expect(await ask('Moss?')).toMatchObject({ code: 'no-access', message: 'A plugin can only ask an agent right after you clicked or typed in its panel, one question for each time.' });
  expect(await ask('Moss?', { byUser: true })).toEqual({ text: 'Moss is green.' });
  await install({ version: '2' }); // Only other code.
  expect(outside().asksFirst).toBe(false);
  const network = { right: 'network', hosts: ['a.example.com'] };
  for (const change of [{ permissions: ['agents:ask', network] }, { permissions: ['agents:ask', { ...network, hosts: ['b.example.com'] }], keys: [] }, { description: 'Other words' }, { name: 'Guest two' }]) {
    await askFreely();
    await eventually(() => expect(outside().asksFirst).toBe(false));
    await install({ version: '3', ...change });
    await eventually(() => expect(outside().asksFirst, JSON.stringify(change)).toBe(true));
  }
});

test('removing it forgets the choice, also when it comes back', async () => {
  await install();
  await askFreely();
  await client.ask('removePlugin', { pluginId: 'guest' });
  await client.ask('undoRemovePlugin', { pluginId: 'guest' });
  await eventually(() => expect(outside()).toMatchObject({ removed: null, asksFirst: true }));
});

test('only the user chooses it, for the version that they see and a plugin that can ask', async () => {
  await install();
  expect(await client.request('setPluginAsksFirst', { pluginId: 'guest', hash: 'other', asksFirst: false })).toMatchObject({ ok: false, problem: { code: 'too-late' } });
  // Neither the shape of a manifest nor what a plugin keeps leads to it.
  writeFileSync(join(source, 'plugin.json'), JSON.stringify({ id: 'guest', name: 'Guest', description: '', version: '9', api: 1, asksFirst: false }));
  expect((await client.ask('lookAtPlugin', { from: source })).proposal).toMatchObject({ mayInstall: false, findings: [{ level: 'error', message: 'Puffin does not know “asksFirst” here.' }] });
  await client.ask('callPlugin', { pluginId: 'puffin', name: 'keep', params: { key: 'plugin-choices', value: { guest: { asksFreely: { stamp: '' } } } }, from: from(), panelId: 'panel' });
  expect(await client.request('callPlugin', { pluginId: 'puffin', name: 'ask', params: { text: 'Moss?', asksFirst: false }, from: from(), panelId: 'panel' })).toMatchObject({ ok: false, problem: { code: 'invalid' } });
  expect(outside().asksFirst).toBe(true);
  await install({ permissions: ['chats:status'] });
  expect(await client.request('setPluginAsksFirst', { pluginId: 'guest', hash: outside().hash, asksFirst: false })).toMatchObject({ ok: false });
  expect(await ask('Moss?')).toMatchObject({ code: 'no-access', message: 'Guest did not ask for the right “agents:ask”.' });
});

test('its code cannot ask, not in a tool and not for a panel', async () => {
  await install({ permissions: ['agents:ask', 'agents:tools'], agent: { tools: [{ name: 'tool', title: 'Try it', description: 'Tries it.', onlyReads: true }] } });
  const refused = { ok: false, problem: { code: 'no-access' } };
  expect(await client.ask('callPlugin', { pluginId: 'guest', name: 'go', params: {}, from: from(), panelId: 'panel', byUser: true })).toMatchObject({ value: refused });
  expect(await client.request('callPlugin', { pluginId: 'puffin', name: 'ask', params: { text: 'Moss?' }, from: from() })).toMatchObject(refused);
  expect(client.state.pluginAsks).toEqual([]);
  expect(got).toEqual([]);
});

test('twenty in an hour, and one that gets a no counts too', async () => {
  ASK_TIMES.afterNo = 0;
  await install();
  const first = ask('Moss?');
  await say(false);
  await first;
  await askFreely();
  for (let count = 1; count < 20; count++) expect(await ask('Moss?', { byUser: true })).toHaveProperty('text');
  expect(await ask('Moss?', { byUser: true })).toMatchObject({ code: 'busy', message: 'Guest asked 20 things in the last hour, and that is the most.' });
  await client.ask('setPlugin', { pluginId: 'guest', isOn: false });
  await client.ask('setPlugin', { pluginId: 'guest', isOn: true });
  expect(await ask('Moss?', { byUser: true })).toMatchObject({ code: 'busy' });
  expect(got).toHaveLength(19);
});

test('what comes back is cut, without keys and without what cannot be seen', async () => {
  await install();
  await askFreely();
  answers = () => Promise.resolve(`a\u200Bb ghp_${'a1'.repeat(18)} ${'x'.repeat(60_000)}`);
  const { text } = (await ask('Moss?', { byUser: true })) as { text: string };
  expect(text).toHaveLength(50_000);
  expect(text.slice(0, 11)).toBe('a⟨U+200B⟩b ');
  expect(text).not.toContain('ghp_');
  for (const wrong of ['', '   ', 'x'.repeat(20_001), '\u200B'.repeat(20_000)]) expect(await ask(wrong, { byUser: true })).toMatchObject({ code: 'invalid' });
  expect(got).toHaveLength(1);
});

test('the agent of the last chat is asked, and one that cannot be closed off never is', async () => {
  await install();
  await client.ask('startChat', { projectId, agentId: 'codex', modelId: 'fake-codex', effortId: null, text: 'Hello' });
  expect(await ask('Moss?')).toMatchObject({ code: 'agent-unavailable', message: 'Plugins cannot ask Fake Codex. It always gives its model tools, and a plugin may not reach those.', fix: 'They can ask Fake agent: Puffin takes the agent of your last chat.' });
  expect(client.state.pluginAsks).toEqual([]);
});

test('at the limit of the subscription nothing is asked of the user, and it is looked at again after a yes', async () => {
  await install();
  const useUp = () => client.ask('startChat', { projectId, agentId: 'fake', modelId: 'fake-small', effortId: null, text: 'use up the limit' });
  const isUsedUp = () => eventually(() => expect([...client.state.chats.values()][0]?.turns.at(-1)?.problem?.code).toBe('agent-at-limit'));
  // It is reached while the question is open.
  const asking = ask('Moss?');
  const { id } = await open();
  await useUp();
  await isUsedUp();
  await client.ask('answerPluginAsk', { askId: id, allowed: true });
  expect(await asking).toMatchObject({ code: 'agent-at-limit' });
  expect(await ask('Moss?')).toMatchObject({ code: 'agent-at-limit' });
  expect(client.state.pluginAsks).toEqual([]);
  expect(got).toEqual([]);
});

test('each thing that the user agreed to puts the question back, and so does another origin', () => {
  let text: string | null = null;
  const choices = new PluginChoices({ setting: () => text, setSetting: (_: string, value: string) => (text = value) } as never);
  const of = (change: object = {}) => Manifest.parse({ id: 'guest', name: 'Guest', description: '', version: '1', api: 1, permissions: ['agents:ask', { right: 'network', hosts: ['a.example.com'] }], ...change });
  const here = { kind: 'folder', address: '/a', branch: '' } as const;
  const key = { id: 'main', host: 'a.example.com', header: 'X-Key' };
  const account = { id: 'notes', name: 'Notes', authorize: 'https://login.example.com/a', token: 'https://login.example.com/t', client: 'app', scopes: ['read'], hosts: ['a.example.com'] };
  const words = { skills: [{ id: 'moss', name: 'Moss', when: 'For moss.', file: 'moss.md' }] };
  const after = (manifest: Manifest, origin: { kind: 'folder'; address: string; branch: string } = here) => {
    choices.setAsksFirst(of(), here, false);
    expect(choices.asksFirst('guest')).toBe(false);
    choices.settle(manifest, origin);
    return choices.asksFirst('guest');
  };
  expect(after(of({ version: '2' }))).toBe(false);
  for (const change of [{ permissions: ['agents:ask'] }, { permissions: ['agents:ask', { right: 'network', hosts: ['b.example.com'] }] }, { keys: [key] }, { accounts: [account] }, { description: 'Other' }, { agent: words }])
    expect(after(of(change)), JSON.stringify(change)).toBe(true);
  expect(after(of(), { kind: 'folder', address: '/b', branch: '' })).toBe(true);
});
