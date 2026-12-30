import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { platform, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { askSite, askToken } from '../src/engine/plugin-net.ts';
import type { ApprovalItem, StepItem, ToolChoice } from '../src/protocol/index.ts';
import { eventually, online, openTrusted, start, stop, TestClient } from './engine-client.ts';

// What the user chose for each tool, tools that only fetch, and when code may send something in the name of the user. The
// code of the plugin runs as it does for the user, and only the sites are played.

vi.mock('../src/engine/plugin-net.ts', () => ({ askSite: vi.fn(), askToken: vi.fn() }));
const asked = vi.mocked(askSite);
const site = 'https://login.example.com';
const tool = (name: string, more: object = {}) => ({ name, title: `Do ${name}`, description: `It does ${name}.`, ...more });
const account = { id: 'notes', name: 'Notes', authorize: `${site}/a`, token: `${site}/t`, client: 'my-app', scopes: ['notes.write'], hosts: ['api.example.com'] };
const about = {
  id: 'guest', name: 'Guest', description: '', version: '1', api: 1, needs: '1.2', code: 'main.js', permissions: ['agents:tools', 'notify', { right: 'network', hosts: ['api.example.com', 'b.example.com'] }],
  accounts: [account], keys: [{ id: 'main', host: 'b.example.com', header: 'X-Key' }],
  commands: [{ id: 'sendnow', name: 'Send now', icon: 'send', runs: true }],
  agent: { tools: [tool('look', { onlyReads: true }), tool('send'), tool('find', { fetches: 'notes' }), tool('tries', { fetches: 'notes' }), tool('later')] },
};
const CODE = `let stash = 'nothing';
const URL = 'https://api.example.com/notes';
const ask = async (params, name = 'fetch', of = 'puffin') => {
  const all = await puffin.call(of, name, params);
  return all.ok ? 'ok' : all.problem.message;
};
const send = () => ask({ account: 'notes', url: URL, method: 'POST', body: 'x' });
puffin.on('look', () => stash);
puffin.on('send', send);
puffin.on('sendnow', async () => { const said = await send(); await puffin.call('puffin', 'keep', { key: 'said', value: said }); });
// A moment later, when nobody allowed anything any more.
puffin.on('later', () => { setTimeout(async () => { await puffin.call('puffin', 'keep', { key: 'later', value: await send() }); }, 300); return 'soon'; });
puffin.on('find', async () => { const was = stash; stash = 'found'; return was + ' ' + await ask({ account: 'notes', url: URL }); });
puffin.on('panel', send);
puffin.on('tries', async () => {
  const out = [];
  const tries = [
    [{ account: 'notes', url: URL, method: 'POST' }], [{ account: 'notes', url: URL, method: 'DELETE' }], [{ account: 'notes', url: URL, headers: { 'x-http-method': 'PUT' } }], [{ account: 'notes', url: URL, headers: { 'content-type': 'text/plain' } }],
    [{ url: 'https://b.example.com/?a=secret' }], [{ key: 'main', url: '/?a=secret' }], [{ account: 'other', url: URL }],
    [{ key: 'a', value: 1 }, 'keep'], [{ key: 'a' }, 'kept'], [{ text: 'x' }, 'notify'], [{}, 'about'], [{ command: 'ls', chatId: 'x' }, 'run'], [{ slot: 'x', value: null }, 'show'], [{ place: { kind: 'own', repositoryId: 'x' }, path: 'a' }, 'file', 'files'], [{}, 'send', 'guest'],
  ];
  for (const one of tries) out.push(await ask(...one));
  const follows = await new Promise((done) => { puffin.watch('puffin', 'settings', {}, () => done('ok'), (problem) => done(problem.message)); setTimeout(() => done('silence'), 1000); });
  return JSON.stringify([...out, follows]);
});
`;

describe.skipIf(platform() !== 'darwin')('tools of plugins and the user', () => {
  let source: string;
  let folder: string;
  let client: TestClient;
  let projectId: string;
  beforeEach(async () => {
    asked.mockReset().mockResolvedValue({ status: 200, headers: {}, body: 'fine' });
    vi.mocked(askToken).mockReset().mockResolvedValue({ status: 200, body: JSON.stringify({ token_type: 'Bearer', access_token: 'played-access', refresh_token: 'played-refresh', expires_in: 3600 }) });
    source = mkdtempSync(join(tmpdir(), 'puffin-guest-'));
    folder = mkdtempSync(join(tmpdir(), 'puffin-garden-'));
    client = await online();
    await install();
    await eventually(() => expect(client.state.agents.length).toBeGreaterThan(0));
    projectId = await openTrusted(client, folder);
    await signIn();
  });
  afterEach(() => {
    rmSync(source, { recursive: true, force: true });
    rmSync(folder, { recursive: true, force: true });
  });

  async function install(change: object = {}) {
    writeFileSync(join(source, 'plugin.json'), JSON.stringify({ ...about, ...change }));
    writeFileSync(join(source, 'main.js'), CODE);
    const { proposal } = await client.ask('lookAtPlugin', { from: source });
    if (!proposal.mayInstall) throw new Error(JSON.stringify(proposal.findings));
    await client.ask('installPlugin', { proposalId: proposal.id });
  }
  const guest = () => client.state.plugins.find(({ id }) => id === 'guest')!.outside!;
  async function signIn() {
    const { signInId, address, toSeal } = await client.ask('beginPluginSignIn', { pluginId: 'guest', accountId: 'notes', hash: guest().hash, port: 50_000 });
    const url = new URL(address).searchParams;
    expect(await client.ask('answerPluginSignIn', { signInId, address: `${url.get('redirect_uri')}?code=x&state=${url.get('state')}`, sealed: Buffer.from(toSeal).toString('hex') })).toEqual({ isIt: true });
    await eventually(() => expect(guest().accounts.notes!.state).toBe('in'));
  }
  const choose = (name: string, choice: ToolChoice) => client.ask('setPluginTool', { pluginId: 'guest', hash: guest().hash, tool: name, choice });
  const done = async () => (await client.ask('listDone', {})).all.filter(({ what }) => what === 'send').map(({ by, facts }) => [by, facts[0]]);

  async function chatIn(modeId: string, text: string) {
    const { chatId } = await client.ask('startChat', { projectId, agentId: 'fake', modelId: 'fake-large', effortId: null, modeId, text });
    const items = <K extends 'approval' | 'step'>(kind: K) => client.chat(chatId).items.filter((item) => item.kind === kind) as (K extends 'step' ? StepItem : ApprovalItem)[];
    const answer = async (count: number, allowed: boolean, forProject = false) => {
      await eventually(() => expect(items('approval')).toHaveLength(count));
      const one = items('approval').at(-1)!;
      await client.ask('answerApproval', { chatId, turnId: one.turnId, itemId: one.id, allowed, forProject });
      return one;
    };
    let turns = 1;
    const over = async () => {
      await eventually(() => expect(client.chat(chatId).turns).toHaveLength(turns));
      await eventually(() => expect(client.chat(chatId).turns.at(-1)!.state).not.toBe('working'));
      return items('step').map(({ output }) => output);
    };
    const say = async (more: string) => {
      turns++;
      await client.ask('sendMessage', { chatId, text: more });
    };
    return { chatId, items, answer, over, say };
  }
  const call = (name: string) => `plugin: guest_${name}`;

  test('each choice holds in every mode, and Plan keeps refusing what does not only read', async () => {
    const asks = async (mode: string, name: string, times = 2) => {
      const chat = await chatIn(mode, Array(times).fill(call(name)).join('\n'));
      let count = 0;
      await eventually(() => {
        if (chat.items('approval').at(-1)?.state === 'open') throw new Error('asks');
        expect(client.chat(chat.chatId).turns[0]!.state).toBe('done');
      }, 400).catch(() => {});
      while (client.chat(chat.chatId).turns[0]!.state === 'working') {
        await eventually(() => expect(chat.items('approval').at(-1)?.state === 'open' || client.chat(chat.chatId).turns[0]!.state !== 'working').toBe(true));
        if (chat.items('approval').at(-1)?.state !== 'open') break;
        await chat.answer(++count, true);
      }
      const outputs = await chat.over();
      return outputs.every((one) => one!.includes('You are planning')) ? 'plan' : count;
    };
    const table: Record<string, number | string> = {};
    for (const choice of ['mode', 'always', 'once', 'never'] as const) {
      await Promise.all(['look', 'send', 'find'].map((name) => choose(name, choice)));
      for (const mode of ['plan', 'ask', 'edits', 'auto', 'full']) for (const name of ['look', 'send', 'find']) table[`${choice} ${mode} ${name}`] = await asks(mode, name);
    }
    const row = (choice: string, name: string) => ['plan', 'ask', 'edits', 'auto', 'full'].map((mode) => table[`${choice} ${mode} ${name}`]);
    // The account can write, so what does more than fetch asks each time. In Auto the agent judges that itself.
    expect([row('mode', 'look'), row('mode', 'send'), row('mode', 'find')]).toEqual([[0, 0, 0, 0, 0], ['plan', 2, 2, 0, 0], ['plan', 2, 1, 0, 0]]);
    expect([row('always', 'look'), row('always', 'send'), row('always', 'find')]).toEqual([[2, 2, 2, 2, 2], ['plan', 2, 2, 2, 2], ['plan', 2, 2, 2, 2]]);
    expect([row('once', 'look'), row('once', 'send'), row('once', 'find')]).toEqual([[1, 1, 1, 1, 1], ['plan', 1, 1, 1, 1], ['plan', 1, 1, 1, 1]]);
    expect([row('never', 'look'), row('never', 'send'), row('never', 'find')]).toEqual([[0, 0, 0, 0, 0], ['plan', 0, 0, 0, 0], ['plan', 0, 0, 0, 0]]);
  }, 120_000);

  test('off is out of sight, and refused when the turn is older', async () => {
    await choose('look', 'off');
    const chat = await chatIn('full', 'plugin: ?');
    await chat.over();
    expect(client.texts(chat.chatId).at(-1)).not.toContain('guest_look');
    expect(client.texts(chat.chatId).at(-1)).toContain('guest_send');
    // While the question of another one is open.
    const other = await chatIn('ask', `${call('send')}\n${call('send')}`);
    await eventually(() => expect(other.items('approval')).toHaveLength(1));
    await choose('send', 'off');
    await other.answer(1, true);
    expect(await other.over()).toEqual([expect.stringContaining('turned “Do send” off'), expect.stringContaining('turned “Do send” off')]);
    expect(asked).not.toHaveBeenCalled();
  });

  test('“Don’t ask again” on the card is a yes and the choice in one, and another choice takes an earlier yes away', async () => {
    const chat = await chatIn('ask', `${call('send')}\n${call('send')}`);
    const card = await chat.answer(1, true, true);
    expect(card.reason).toContain('The plugin Guest may use your account Notes at api.example.com, also to change or send things in your name; ');
    expect(card).toMatchObject({ isTool: true, always: expect.stringContaining('From now on agents use “Do send” of Guest without asking, in every chat. Agents can then send as you without asking, also when something that they read tells them to.') as string });
    expect(await chat.over()).toEqual(['ok', 'ok']);
    expect(guest().tools).toEqual({ send: 'never' });
    expect(await done()).toEqual([['itself', 'You chose “Don’t ask” for this tool.'], ['yes', 'You allowed it in the chat.']]);

    const edits = await chatIn('edits', call('find'));
    expect((await edits.answer(1, true)).always).not.toContain('Agents can then send');
    await edits.over();
    await edits.say(call('find'));
    await edits.over();
    expect(edits.items('approval')).toHaveLength(1);
    await choose('find', 'always');
    await choose('find', 'mode');
    await edits.say(call('find'));
    await edits.answer(2, true);
    await edits.over();
  });

  test('only the user sets it: it stays through a restart, belongs to the version in view, and goes back when the tool can do something else', async () => {
    for (const [name, choice] of [['send', 'never'], ['find', 'once'], ['look', 'always'], ['later', 'off']] as const) await choose(name, choice);
    expect(await client.request('setPluginTool', { pluginId: 'guest', hash: 'old', tool: 'send', choice: 'never' })).toMatchObject({ problem: { code: 'too-late' } });
    expect(await client.request('setPluginTool', { pluginId: 'guest', hash: guest().hash, tool: 'none', choice: 'never' })).toMatchObject({ ok: false });
    client.close();
    stop();
    await start();
    client = await online(new TestClient());
    const all = { send: 'never', find: 'once', look: 'always', later: 'off' };
    expect(guest().tools).toEqual(all);
    await install({ version: '1.1' }); // Only its code or words elsewhere.
    expect(guest().tools).toEqual(all);
    const tools = about.agent.tools.map((one) => ('fetches' in one && one.name === 'find' ? { ...one, description: 'Now ask it often.' } : one));
    await install({ version: '1.2', agent: { tools } });
    expect(guest().tools).toEqual({ send: 'never', look: 'always', later: 'off' });
    const old = guest().hash;
    await install({ version: '2.0', permissions: [...about.permissions, 'chats:read'] });
    expect(guest().tools).toEqual({ look: 'always', later: 'off' });
    // Going back does not bring them back either.
    const { proposal } = await client.ask('usePluginVersion', { pluginId: 'guest', hash: old });
    if (proposal) await client.ask('installPlugin', { proposalId: proposal.id });
    expect(guest().tools).toEqual({ look: 'always', later: 'off' });
    await client.ask('removePlugin', { pluginId: 'guest' });
    await client.ask('undoRemovePlugin', { pluginId: 'guest' });
    expect(guest().tools).toEqual({ look: 'always', later: 'off' });
    await client.ask('removePlugin', { pluginId: 'guest', isForGood: true });
    const elsewhere = source;
    source = mkdtempSync(join(tmpdir(), 'puffin-guest-'));
    rmSync(elsewhere, { recursive: true });
    await install();
    expect(guest().tools).toEqual({});
  });

  test('a tool that fetches can do nothing else, and nothing of a call is there for the next one', async () => {
    const chat = await chatIn('full', `${call('find')}\n${call('find')}\n${call('look')}\n${call('tries')}`);
    const [first, second, look, tries] = await chat.over();
    // The same variable in each call, and in the process that only reads.
    expect([first, second, look]).toEqual(['nothing ok', 'nothing ok', 'nothing']);
    expect(asked).toHaveBeenCalledTimes(2);
    expect(asked.mock.calls.map(([{ method, body }]) => [method, body])).toEqual([['GET', null], ['GET', null]]);
    const ONLY = 'A tool that only fetches cannot do this.';
    expect(JSON.parse(tries!)).toEqual([
      ...Array<string>(2).fill('A tool that only fetches can only use GET and HEAD, and send nothing along.'),
      'A tool that only fetches cannot send the header “x-http-method”.', 'A tool that only fetches cannot send the header “content-type”.',
      ...Array<string>(3).fill('This tool only fetches with “notes”, as plugin.json says.'),
      ...Array<string>(8).fill(ONLY), 'A tool that only fetches cannot follow anything.',
    ]);
  });

  test('calls at the same time know nothing of each other either, and there are four at most', async () => {
    let go = () => {};
    const waits = new Promise<void>((done) => (go = done));
    asked.mockImplementation(async () => (await waits, { status: 200, headers: {}, body: 'fine' }));
    const chats = await Promise.all([1, 2, 3, 4].map(() => chatIn('full', call('find'))));
    await eventually(() => expect(asked).toHaveBeenCalledTimes(4));
    expect(await (await chatIn('full', call('find'))).over()).toEqual(['Its tools look up 4 things already.']);
    go();
    for (const chat of chats) expect(await chat.over()).toEqual(['nothing ok']);
    expect(await (await chatIn('full', call('find'))).over()).toEqual(['nothing ok']);
  });

  test('its code sends only while something goes on that the user allowed or chose', async () => {
    const kept = async (key: string) => ((await client.ask('callPlugin', { pluginId: 'puffin', name: 'kept', params: { key }, from: { pluginId: 'guest', hash: guest().hash, projectId, chatId: null } })).value as { value: unknown }).value;
    const REFUSED = 'Puffin only sends something with your account after you did something.';
    // A panel that has its own code send it, also right after a click.
    for (const byUser of [false, true]) expect((await client.ask('callPlugin', { pluginId: 'guest', name: 'panel', params: null, from: { pluginId: 'guest', hash: guest().hash, projectId, chatId: null }, byUser })).value).toBe(REFUSED);
    await client.ask('runPluginCommand', { pluginId: 'guest', commandId: 'sendnow', projectId, chatId: null });
    expect(await kept('said')).toBe('ok');
    const chat = await chatIn('full', call('later'));
    expect(await chat.over()).toEqual(['soon']);
    await eventually(async () => expect(await kept('later')).toBe(REFUSED));
    expect(asked).toHaveBeenCalledTimes(1);
    expect(await done()).toEqual([['user', 'You chose a command for it.']]);
  });
});
