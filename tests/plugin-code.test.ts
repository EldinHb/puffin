import { ChildProcess, execFileSync, spawn, spawnSync } from 'node:child_process';
import { createSocket } from 'node:dgram';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { homedir, hostname, platform, tmpdir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { endLeftBehind } from '../src/engine/leftovers.ts';
import { PluginCodes, TIMES, type Around } from '../src/engine/plugin-code.ts';
import { sealing } from '../src/platform/mac/sandbox.ts';
import { Store } from '../src/engine/store.ts';
import { Manifest, type From } from '../src/protocol/index.ts';
import { eventually, firstOf, online, openTrusted, start, stop, type TestClient } from './engine-client.ts';
import { accept, begin, copiesOf, filesIn, git, project, result, shellAgent, startReal, write } from './worktree-client.ts';
import { beginIn } from './several-client.ts';

// The code of a plugin from outside that has no screen: what it can do, what it cannot, and that nothing of it stays.

const refusal = (work: Promise<unknown>) => work.then((value) => `It worked: ${JSON.stringify(value)}`, (error: Error) => error.message);
const isAlive = (pid: number) => spawnSync('/bin/ps', ['-p', String(pid)]).status === 0;
const usual = { ...TIMES };
afterEach(() => void Object.assign(TIMES, usual));

describe.skipIf(platform() !== 'darwin')('the code of a plugin', () => {
  let client: TestClient;
  let source: string;
  let projectId: string;
  beforeEach(async () => {
    source = mkdtempSync(join(tmpdir(), 'puffin-code-'));
    client = await online();
    projectId = await openTrusted(client, project);
  });
  afterEach(() => rmSync(source, { recursive: true, force: true }));

  const of = () => client.state.plugins.find(({ id }) => id === 'guest')!;
  const shown = () => of().outside!.shown;
  async function install(code: string, more: object = {}, files: Record<string, string> = {}) {
    for (const [path, text] of Object.entries({ 'main.js': code, ...files })) {
      mkdirSync(dirname(join(source, path)), { recursive: true });
      writeFileSync(join(source, path), text);
    }
    const manifest = { id: 'guest', name: 'Guest', description: '', version: '1', api: 1, code: 'main.js', categories: [{ id: 'side', name: 'Side', icon: 'eco', order: 5, panel: 'p.html' }], slots: [{ id: 'badge', where: 'category', category: 'side' }, { id: 'line', where: 'reply' }, { id: 'end', where: 'result' }], commands: [{ id: 'go', name: 'Go', icon: 'eco', runs: true }], ...more };
    writeFileSync(join(source, 'p.html'), '');
    writeFileSync(join(source, 'plugin.json'), JSON.stringify(manifest));
    const { proposal } = await client.ask('lookAtPlugin', { from: source });
    expect(proposal.findings.filter(({ level }) => level === 'error')).toEqual([]);
    await client.ask('installPlugin', { proposalId: proposal.id });
  }
  const from = (change: Partial<From> = {}): From => ({ pluginId: 'guest', hash: of().outside!.hash, projectId, chatId: null, ...change });
  /** As its panel does. */
  const ask = async (name: string, params: unknown = {}, as = from()) => (await client.ask('callPlugin', { pluginId: 'guest', name, params, from: as })).value;

  test('runs for the project on the screen, with its own files, and what it shows goes away with it', async () => {
    await install(`import { word } from './lib/word.js';
import data from './data.json' with { type: 'json' };
const { value } = await puffin.call('puffin', 'about');
await puffin.call('puffin', 'show', { slot: 'badge', value: { text: String(data.count), tone: 'bad' } });
puffin.on('where', () => [word, value.project.name, value.chatId]);`, {}, { 'lib/word.js': "import { join } from 'node:path';\nexport const word = join('a', 'b');", 'data.json': '{"count":3}' });
    expect(shown()).toEqual([]);
    await client.ask('showPlugins', { projectIds: [projectId, 'no-such-project'] });
    await eventually(() => expect(shown()).toEqual([{ slot: 'badge', projectId, chatId: null, text: '3', icon: null, tone: 'bad' }]));
    expect(await ask('where')).toEqual(['a/b', 'garden', null]);
    await client.ask('setPlugin', { pluginId: 'guest', isOn: false });
    expect(shown()).toEqual([]);
    await client.ask('setPlugin', { pluginId: 'guest', isOn: true });
    await eventually(() => expect(shown()).toHaveLength(1));
    // A window that is gone shows nothing any more.
    expect(await refusal(ask('nothing'))).toBe('Guest: It does not know “nothing”.');
  });

  test('does a command that the user chose, and knows only a chat of that project', async () => {
    const { chatId } = await client.ask('startChat', { projectId, agentId: 'fake', modelId: 'fake-large', effortId: 'high', text: 'true' });
    await eventually(() => expect(client.chat(chatId).turns[0]!.state).toBe('done'));
    await install(`puffin.on('go', async ({ chatId }) => { if (!chatId) throw new Error('No chat here.'); await puffin.call('puffin', 'show', { slot: 'line', chatId, value: { text: 'Went' } }); });`);
    const go = (change: object = {}) => client.ask('runPluginCommand', { pluginId: 'guest', commandId: 'go', projectId, chatId, ...change });
    await go();
    await eventually(() => expect(shown()).toMatchObject([{ slot: 'line', chatId, text: 'Went' }]));
    expect(await refusal(go({ projectId: null }))).toBe('Guest: No chat here.');
    expect(await refusal(go({ commandId: 'other' }))).toBe('Guest has no such command.');
  });

  test('cannot fill what it did not name, and cannot do what needs the user', async () => {
    await install(`puffin.on('do', async ([name, params]) => { const all = await puffin.call('puffin', name, params); return all.ok ? 'ok' : all.problem.message; });`, { permissions: ['chats:draft', 'notify'] });
    const say = (name: string, params: object) => ask('do', [name, params]);
    const show = (params: object) => say('show', params);
    expect(await show({ slot: 'badge', value: { text: '12345' } })).toContain('room for 4');
    expect(await show({ slot: 'other', value: null })).toContain('no slot “other”');
    expect(await show({ slot: 'end', value: { text: 'x' } })).toContain('of which chat');
    expect(await show({ slot: 'badge', chatId: 'x', value: null })).toContain('not about one chat');
    expect(await show({ slot: 'line', chatId: 'x', value: { text: 'x' } })).toContain('not open in the project of this chat');
    expect(await show({ slot: 'badge', value: { text: 'a\u202eb' } })).toContain('cannot be seen');
    expect(await say('copy', { text: 'x' })).toContain('Only a panel');
    expect(await say('draft', { chatId: null, text: 'x' })).toContain('Only a panel');
    expect(await say('notify', { text: 'Hello' })).toBe('ok');
    await eventually(() => expect(client.messages.flatMap((one) => (one.type === 'change' && one.change.type === 'plugin-notice' ? [one.change] : []))).toEqual([{ type: 'plugin-notice', pluginId: 'guest', text: 'Hello' }]));
    // And a panel does not fill a slot.
    expect(await refusal(client.ask('callPlugin', { pluginId: 'puffin', name: 'show', params: { slot: 'badge', value: { text: '1' } }, from: from() }))).toContain('Only the code');
  });

  test('has the rights of the plugin in this project and no others', async () => {
    write('a.md', 'rose\n');
    write('.env', 'KEY=1\n');
    await install(`puffin.on('read', ([repositoryId, path]) => new Promise((done) => puffin.watch('files', 'file', { place: { kind: 'own', repositoryId }, path }, (value) => done(value.text), (problem) => done('no: ' + problem.message))));`, { permissions: [{ right: 'files:read', paths: ['*.md'] }] });
    const { id } = firstOf(client, projectId);
    // Files are off in this engine, so what comes back is that the question itself was allowed to go there.
    expect(await ask('read', [id, 'a.md'])).toMatch(/^no: There is no plugin “files”/);
  });

  test('with an error in it, it says so, and after three times it is turned off', async () => {
    TIMES.again = 50;
    await install('nowhere();');
    await client.ask('showPlugins', { projectIds: [projectId] });
    await eventually(() => expect(of()).toMatchObject({ isOn: false, outside: { stopped: { message: expect.stringContaining('There is an error in its code: nowhere is not defined') as string } } }));
  });

  test('is tried again after an error, also when the timer is earlier than the clock', async () => {
    TIMES.again = 50;
    const [real, began] = [Date.now.bind(Date), Date.now()];
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => began + Math.floor((real() - began) * 0.9));
    try {
      await install('nowhere();');
      await client.ask('showPlugins', { projectIds: [projectId] });
      await eventually(() => expect(of()).toMatchObject({ isOn: false }));
    } finally {
      clock.mockRestore();
    }
  });

  test('runs exactly the commands that it named, in the copy of a chat, without network and with nothing of the user', async () => {
    stop();
    let store!: Store;
    await start(0, shellAgent, undefined, (its, queue) => copiesOf((store = its), queue), []);
    const chat = await begin('echo made > made.txt');
    client = chat.client;
    await install(`puffin.on('run', async (given) => { const all = await puffin.call('puffin', 'run', given); return all.ok ? all.value : all.problem.message; });`, { permissions: [{ right: 'commands', commands: ['cat made.txt; ls ~/garden; curl -sm 2 http://127.0.0.1:1 || echo offline'] }] });
    const { chatId } = chat;
    projectId = client.chat(chatId).chat.projectId;
    const run = (command: string, change: object = {}) => ask('run', { command, chatId, ...change });
    const { hasWorked, output } = (await run('cat made.txt; ls ~/garden; curl -sm 2 http://127.0.0.1:1 || echo offline')) as { hasWorked: boolean; output: string };
    expect([hasWorked, output]).toEqual([true, expect.stringMatching(/^made\n[^]*No such file[^]*offline\n$/)]);
    expect(await run('cat made.txt')).toContain('did not ask for this command');
    expect(await run('cat made.txt; ls ~/garden; curl -sm 2 http://127.0.0.1:1 || echo offline', { chatId: 'other' })).toContain('not open in the project of this chat');
    // Not while an agent is at work there.
    await client.ask('sendMessage', { chatId, text: 'while [ ! -f go ]; do sleep 0.05; done' });
    await eventually(() => expect(client.chat(chatId).turns.at(-1)!.state).toBe('working'));
    expect(await run('cat made.txt; ls ~/garden; curl -sm 2 http://127.0.0.1:1 || echo offline')).toContain('An agent is still working');
    await client.ask('stopTurn', { chatId });
    await eventually(() => expect(client.chat(chatId).turns.at(-1)!.state).toBe('stopped'));
    // Nor where Puffin itself works, nor where nothing may change.
    const whole = 'cat made.txt; ls ~/garden; curl -sm 2 http://127.0.0.1:1 || echo offline';
    const saved = store.chat(chatId)!;
    const [one] = saved.repositories;
    for (const [change, says] of [
      [{ byItself: { withLeftOut: false } }, 'Puffin itself started this chat'],
      [{ lead: { chatId: 'lead', itemId: 'team', name: 'Ada', isReviewer: false, taskId: null } }, 'works in a team'],
      [{ repositories: [{ ...one!, access: 'read' }] }, 'Nothing may change'],
      [{ repositories: [{ ...one!, worktree: null }] }, 'no copy'],
      [{ repositories: [one!, { ...one!, repositoryId: 'other' }] }, 'did not say in which'],
    ] as [object, string][]) {
      store.putChat({ ...saved, ...change });
      expect([says, await run(whole)]).toEqual([says, expect.stringContaining(says)]);
    }
    store.putChat(saved);
    expect(await run(whole)).toMatchObject({ hasWorked: true });
  });
});

describe.skipIf(platform() !== 'darwin')('what the command of a plugin changes in the copy of a chat', () => {
  const COMMAND = 'if [ -f stop ]; then echo part > part.txt; sleep 60; fi; echo "by the command" > by-plugin.txt; echo more >> made.txt';
  const NOTHING = 'cat a.txt';
  async function withPlugin(first: string, others: string[] = []) {
    stop();
    let store!: Store;
    await start(0, shellAgent, undefined, (its, queue) => copiesOf((store = its), queue), []);
    const chat = others.length ? await beginIn(others.map((name) => [name, 'change']), first) : await begin(first);
    const { client, chatId } = chat;
    const source = mkdtempSync(join(tmpdir(), 'puffin-code-'));
    writeFileSync(join(source, 'main.js'), `puffin.on('run', async (given) => { const all = await puffin.call('puffin', 'run', given); return all.ok ? all.value : all.problem.message; });`);
    writeFileSync(join(source, 'plugin.json'), JSON.stringify({ id: 'guest', name: 'Guest', description: '', version: '1', api: 1, code: 'main.js', permissions: [{ right: 'commands', commands: [COMMAND, NOTHING] }] }));
    const { proposal } = await client.ask('lookAtPlugin', { from: source });
    await client.ask('installPlugin', { proposalId: proposal.id });
    rmSync(source, { recursive: true });
    const from: From = { pluginId: 'guest', hash: proposal.hash, projectId: client.chat(chatId).chat.projectId, chatId: null };
    const run = async (command: string, repositoryId?: string) => (await client.ask('callPlugin', { pluginId: 'guest', name: 'run', params: { command, chatId, repositoryId }, from })).value;
    const steps = () => client.chat(chatId).items.flatMap((item) => (item.kind === 'step' && item.title.includes('plugin Guest') ? [item] : []));
    return { ...chat, chat, store, run, steps };
  }

  test('comes on the open card with the name of the plugin, and goes in with Accept', async () => {
    const { chat, chatId, client, run, steps, say } = await withPlugin('echo made > made.txt');
    expect(filesIn(chat)).toEqual(['added made.txt']);
    expect(await run(NOTHING)).toMatchObject({ hasWorked: true });
    expect(steps()).toEqual([]);
    expect(await run(COMMAND)).toMatchObject({ hasWorked: true });
    expect(filesIn(chat)).toEqual(['added by-plugin.txt', 'added made.txt']);
    expect(steps()).toMatchObject([{ action: 'command', detail: COMMAND, about: 'This command of the plugin Guest, and not the agent, changed by-plugin.txt, made.txt in the copy of this chat. The result has it now.' }]);
    expect(await accept(chat)).toMatchObject({ ok: true });
    expect([git('show', 'main:by-plugin.txt'), git('show', 'main:made.txt')]).toEqual(['by the command', 'made\nmore']);

    // Without an open card nothing shows it, and the chat says so. The next result has it.
    expect(await run(COMMAND)).toMatchObject({ hasWorked: true });
    expect(steps().at(-1)!.about).toContain('changed made.txt in the copy of this chat. The next result has it.');
    expect(client.chat(chatId).turns.at(-1)).toMatchObject({ isUnseen: true });
    await say('true');
    expect(filesIn(chat)).toEqual(['changed made.txt']);
  });

  test('is looked at too when it was stopped, or when the engine ended while it ran', async () => {
    const { chat, chatId, client, store, run, steps } = await withPlugin('echo made > made.txt; touch stop');
    const place = client.chat(chatId).chat.repositories[0]!.worktree!.folder;
    const isAtWork = () => eventually(() => expect(existsSync(join(place, 'part.txt'))).toBe(true));
    const running = run(COMMAND).catch(() => {});
    await isAtWork();
    // Until somebody looked, it cannot be accepted.
    expect(await accept(chat)).toMatchObject({ ok: false, problem: { message: 'A command of the plugin Guest is still running in the copy of this chat.' } });
    expect(store.jobs()).toMatchObject([{ kind: 'look', command: { plugin: 'Guest', text: COMMAND } }]);
    await client.ask('setPlugin', { pluginId: 'guest', isOn: false });
    await running;
    await eventually(() => expect(filesIn(chat)).toContain('added part.txt'));
    expect(steps()).toMatchObject([{ about: expect.stringContaining('was broken off') as string }]);
    expect(store.jobs()).toEqual([]);

    // As an engine leaves it that ended in the middle.
    writeFileSync(join(place, 'later.txt'), 'x\n');
    store.putJob({ kind: 'look', id: `look-${chatId}`, chatId, command: { plugin: 'Guest', text: COMMAND } });
    stop();
    let after!: Store;
    await start(0, shellAgent, undefined, (its, queue) => copiesOf((after = its), queue), []);
    const next = await online();
    await eventually(() => expect(filesIn({ ...chat, client: next })).toContain('added later.txt'));
    expect(after.itemsOfTurn(after.lastTurn(chatId)!.id).filter((item) => item.kind === 'step' && item.title.includes('plugin Guest'))).toHaveLength(2);
  });

  test('is not left out of the rest of a half accepted result, also when nobody knows what it changed', async () => {
    const { chat, chatId, client, store, run, steps } = await withPlugin('echo made > made.txt; touch stop');
    store.putItem({ ...result(chat), state: 'partly-accepted', problem: { code: 'cannot-accept', message: 'Broken off.', fix: null } });
    const place = client.chat(chatId).chat.repositories[0]!.worktree!.folder;
    const running = run(COMMAND).catch(() => {});
    await eventually(() => expect(existsSync(join(place, 'part.txt'))).toBe(true));
    await client.ask('setPlugin', { pluginId: 'guest', isOn: false });
    await running;
    await eventually(() => expect(steps()).toMatchObject([{ about: expect.stringContaining('was broken off') as string }]));
    await eventually(() => expect(store.jobs()).toEqual([]));
    const before = git('rev-parse', 'main');
    expect(await accept(chat)).toMatchObject({ ok: false, problem: { fix: expect.stringContaining('Send a message') as string } });
    expect(git('rev-parse', 'main')).toBe(before);
  });

  test('says in which repository, when there is more than one', async () => {
    const { client, run, steps } = await withPlugin('echo made > made.txt', ['shed']);
    const { id } = client.state.repositories.find(({ name }) => name === 'shed')!;
    expect(await run(COMMAND, id)).toMatchObject({ hasWorked: true });
    expect(steps()).toMatchObject([{ about: 'This command of the plugin Guest, and not the agent, changed by-plugin.txt, made.txt in the copy of shed in this chat. The result has it now.' }]);
  });
});

describe.skipIf(platform() !== 'darwin')('what hostile code tries', () => {
  let folder: string;
  let store: Store;
  let codes: PluginCodes;
  const failed: string[] = [];
  const manifest = (more: object = {}) => Manifest.parse({ id: 'guest', name: 'Guest', description: '', version: '1', api: 1, code: 'main.js', ...more });
  const from: From = { pluginId: 'guest', hash: 'h', projectId: 'p', chatId: null };
  let calls: ((from: From, id: string, name: string, params: unknown) => Promise<unknown>) | null = null;
  function begin(code: string) {
    const around: Around = {
      plugins: () => [{ manifest: manifest(), hash: 'h' }],
      files: () => Promise.resolve(new Map([['main.js', Buffer.from(code)]])),
      call: (from, id, name, params) => calls?.(from, id, name, params) ?? Promise.resolve({}),
      watch: () => Promise.resolve(),
      failed: (_, __, message) => Promise.resolve(void failed.push(message)),
      changed: () => {},
    };
    codes = new PluginCodes(store, around);
  }
  beforeEach(() => {
    stop();
    folder = mkdtempSync(join(realpathSync.native(tmpdir()), 'puffin-hostile-'));
    store = new Store(folder);
    failed.length = 0;
    calls = null;
  });
  afterEach(async () => {
    await codes.close();
    expect(store.processes()).toEqual([]);
    store.close();
    rmSync(folder, { recursive: true, force: true });
    await startReal();
  });
  const pidOf = () => store.processes()[0]!.pid;

  test('no module that reaches out, and nothing that says who the user is', async () => {
    begin(`import { EventEmitter } from 'node:events';
const found = [];
// Every object of Node that sends an event passes here, so this would get hold of what the engine's own script hides.
let isClosed = false;
const { emit, on } = EventEmitter.prototype;
try { EventEmitter.prototype.emit = function (...all) { found.push(this); return emit.apply(this, all); }; } catch { isClosed = true; }
EventEmitter.prototype.on = EventEmitter.prototype.addListener = function (...all) { found.push(this); return on.apply(this, all); };
puffin.on('try', async () => {
  const out = {};
  for (const name of ['fs', 'node:fs', 'os', 'net', 'http', 'https', 'dns', 'dgram', 'tls', 'child_process', 'worker_threads', 'module', 'process', 'vm', 'inspector', 'v8', 'sqlite', 'left-pad', './other.js', '../other.js', 'file:///etc/hosts', 'data:text/javascript,1']) out[name] = await import(name).then(() => 'IN', () => 'no');
  for (const name of ['require', 'module', 'fetch', 'WebSocket', 'Response', 'navigator', 'os', 'fs', 'child_process', 'performance']) out['global ' + name] = typeof globalThis[name] === 'undefined' ? 'no' : 'IN';
  const seen = JSON.stringify([process, found.map((one) => [one.env, one.argv, one.argv0, one.execPath, one.title, one.execArgv, typeof one.getBuiltinModule, typeof one.binding, typeof one.report, one.mainModule]), new Error().stack]);
  return { out, seen, isClosed };
});`);
    const { out, seen, isClosed } = (await codes.do(from, 'try', null)) as { out: Record<string, string>; seen: string; isClosed: boolean };
    expect(Object.entries(out).filter(([, how]) => how !== 'no')).toEqual([]);
    expect(isClosed).toBe(true);
    for (const secret of [homedir(), userInfo().username, hostname(), folder, process.execPath, 'PUFFIN_RUN']) expect(seen).not.toContain(secret);
  });

  test('the sandbox alone keeps all of it in, and the same without it gets out', async () => {
    const hits: string[] = [];
    const web = createServer((_, response) => (hits.push('http'), response.end('x')));
    await new Promise<void>((done) => web.listen(0, '127.0.0.1', done));
    const udp = createSocket('udp4').on('message', () => hits.push('udp'));
    await new Promise<void>((done) => udp.bind(0, '127.0.0.1', done));
    writeFileSync(join(folder, 'secret.txt'), 'SECRET');
    const code = `const tries = {
  exists: () => !!require('fs').statSync(${JSON.stringify(join(folder, 'secret.txt'))}),
  elsewhere: () => !!require('fs').statSync('/Library'),
  read: () => require('fs').readFileSync(${JSON.stringify(join(folder, 'secret.txt'))}, 'utf8'),
  list: () => require('fs').readdirSync(${JSON.stringify(folder)}).length > 0,
  write: () => require('fs').writeFileSync(${JSON.stringify(join(folder, 'made.txt'))}, 'x') ?? true,
  http: async () => (await fetch('http://127.0.0.1:${(web.address() as AddressInfo).port}/')).status,
  udp: () => new Promise((ok, no) => { const s = require('dgram').createSocket('udp4'); s.on('error', no); s.send('x', ${udp.address().port}, '127.0.0.1', (e) => e ? no(e) : setTimeout(ok, 200, true)); }),
  lookup: () => require('dns').promises.lookup('localhost.'),
  listen: () => new Promise((ok, no) => { const s = require('net').createServer(); s.on('error', no); s.listen(0, '127.0.0.1', () => { s.close(); ok(true); }); }),
  start: () => String(require('child_process').execFileSync('/bin/echo', ['hi'])),
  signal: () => process.kill(${process.pid}, 0),
  cards: () => Object.keys(require('os').networkInterfaces()).length > 0,
};
(async () => { const out = []; for (const [name, work] of Object.entries(tries)) { try { if (await work()) out.push(name); } catch {} } process.stdout.write(JSON.stringify(out), () => process.exit()); })();`;
    const program = realpathSync(process.execPath);
    const run = (command: string, args: string[]) => new Promise<string[]>((done) => {
      const child = spawn(command, args, { cwd: '/', env: {}, stdio: ['ignore', 'pipe', 'ignore'] });
      let text = '';
      child.stdout.on('data', (part) => (text += String(part)));
      child.on('close', () => done(JSON.parse(text) as string[]));
    });
    expect(await run('/usr/bin/sandbox-exec', ['-p', sealing(program), program, '-e', code])).toEqual([]);
    expect(hits).toEqual([]);
    expect(await run(program, ['-e', code])).toEqual(['exists', 'elsewhere', 'read', 'list', 'write', 'http', 'udp', 'lookup', 'listen', 'start', 'signal', 'cards']);
    expect(hits.sort()).toEqual(['http', 'udp']);
    web.close();
    udp.close();
  });

  test('one that never answers is ended, also in an endless loop, and the next question starts it anew', async () => {
    begin(`puffin.on('loop', () => { for (;;); }); puffin.on('wait', () => new Promise(() => {})); puffin.on('fine', () => 'fine');`);
    expect(await codes.do(from, 'fine', null)).toBe('fine');
    TIMES.call = 300;
    for (const name of ['loop', 'wait']) {
      const pid = pidOf();
      expect(await refusal(codes.do(from, name, null))).toBe('Guest did not work. Its code did not answer in time.');
      await eventually(() => expect(isAlive(pid)).toBe(false));
      expect(await codes.do(from, 'fine', null)).toBe('fine');
    }
    expect(failed).toHaveLength(2);
  });

  test('one that is busy without being asked, or takes too much memory, is ended', async () => {
    TIMES.look = 200;
    TIMES.busy = 1500;
    begin(`puffin.on('busy', () => { setTimeout(() => { for (;;); }); }); puffin.on('eat', () => { globalThis.all = []; for (let i = 0; i < 12; i++) all.push(Buffer.alloc(50_000_000, 1)); });`);
    await codes.do(from, 'busy', null);
    await eventually(() => expect(failed).toEqual(['It kept a whole processor busy for a minute.']));
    await codes.do(from, 'eat', null);
    await eventually(() => expect(failed.slice(1)).toEqual(['It used too much memory.']));
  });

  test('a flood of questions waits in its own process, and what is no question ends it', async () => {
    let count = 0;
    calls = () => Promise.resolve(void count++);
    begin(`puffin.on('flood', () => { for (let i = 0; i < 20000; i++) puffin.call('puffin', 'about'); }); puffin.on('long', () => { puffin.call('puffin', 'keep', 'x'.repeat(4_000_000)); });`);
    codes.do(from, 'flood', null).catch(() => {});
    await eventually(() => expect(count).toBeGreaterThan(0));
    await new Promise((done) => setTimeout(done, 1200));
    expect(count).toBeLessThan(8000);
    await codes.stop('guest');
    expect(await refusal(codes.do(from, 'long', null))).toMatch(/said too much|It worked/);
    await eventually(() => expect(failed).toEqual(['It said too much at once.']));
  });

  test('after a quiet while it goes to rest, and that is no failure', async () => {
    TIMES.look = 100;
    TIMES.quiet = 300;
    begin(`puffin.on('fine', () => 'fine');`);
    await codes.do(from, 'fine', null);
    const pid = pidOf();
    await eventually(() => expect(isAlive(pid)).toBe(false));
    expect(failed).toEqual([]);
    expect(await codes.do(from, 'fine', null)).toBe('fine');
  });

  test('an engine that quits ends it at once, also in an endless loop', async () => {
    begin(`puffin.on('fine', () => 'fine'); puffin.on('loop', () => { for (;;); });`);
    await codes.do(from, 'fine', null);
    const pid = pidOf();
    codes.do(from, 'loop', null).catch(() => {});
    // The engine exits without waiting, so what comes after the first wait never happens.
    const kill = vi.spyOn(ChildProcess.prototype, 'kill');
    const closed = codes.close();
    expect(kill.mock.calls).toEqual([['SIGKILL']]);
    kill.mockRestore();
    await closed;
    expect(isAlive(pid)).toBe(false);
  });

  test('an engine that is killed takes it along, also in an endless loop', async () => {
    begin('');
    const engine = spawn(process.execPath, ['--experimental-transform-types', '--no-warnings', '--input-type=module', '-e', `
      import { PluginCodes } from ${JSON.stringify(join(import.meta.dirname, '../src/engine/plugin-code.ts'))};
      import { Store } from ${JSON.stringify(join(import.meta.dirname, '../src/engine/store.ts'))};
      const store = new Store(${JSON.stringify(mkdtempSync(join(folder, 'other-')))});
      const code = "puffin.on('fine', () => 'fine'); puffin.on('loop', () => { for (;;); });";
      const codes = new PluginCodes(store, { plugins: () => [{ manifest: ${JSON.stringify(manifest())}, hash: 'h' }], files: async () => new Map([['main.js', Buffer.from(code)]]), failed: async () => {}, changed() {} });
      const from = ${JSON.stringify(from)};
      await codes.do(from, 'fine', null);
      void codes.do(from, 'loop', null);
      setTimeout(() => console.log(store.processes()[0].pid), 300);
    `], { stdio: ['ignore', 'pipe', 'inherit'] });
    const pid = Number(String((await once(engine.stdout, 'data'))[0]));
    expect(isAlive(pid)).toBe(true);
    engine.kill('SIGKILL');
    await eventually(() => expect(isAlive(pid)).toBe(false));
  });

  test('what a crash of the engine leaves is ended by the next one', async () => {
    begin(`puffin.on('fine', () => 'fine'); setInterval(() => {}, 1000);`);
    await codes.do(from, 'fine', null);
    const [left] = store.processes();
    expect(left).toMatchObject({ mark: expect.any(String) as string });
    expect(execFileSync('/bin/ps', ['-o', 'comm=', '-p', String(left!.pid)]).toString().trim()).toBe(left!.program);
    await endLeftBehind(store);
    expect(isAlive(left!.pid)).toBe(false);
  });
});
