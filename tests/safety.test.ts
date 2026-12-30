import { createHash } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test, vi } from 'vitest';
import type { TurnInput } from '../src/engine/agents/agent.ts';
import { endLeftBehind, endProcesses, identify, killAfterLook, ProcessTree, spawnRecorded } from '../src/engine/leftovers.ts';
import { logFault } from '../src/engine/log.ts';
import { Store } from '../src/engine/store.ts';
import type { ApprovalItem } from '../src/protocol/index.ts';
import { connectionKey, openDataFolder } from '../src/system/data-folder.ts';
import { agentThat, eventually, firstOf, folder, naming, online, openTrusted, start, startChat, stop, TestClient, until } from './engine-client.ts';

const chatIn = (projectId: string, text = 'Hi') => ({ projectId, agentId: 'fake', modelId: 'fake-large', effortId: null, text });

function repository(name = 'project') {
  const project = join(realpathSync.native(folder), name);
  mkdirSync(project);
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: project, encoding: 'utf8' });
  git('init', '-q');
  return { project, git };
}

// ---- Trust ----

test('looking at a folder before it is trusted starts nothing in it', async () => {
  const { project, git } = repository();
  const sprung = join(folder, 'sprung');
  const trap = join(project, 'trap.sh');
  writeFileSync(trap, `#!/bin/sh\necho "$0 $@" >> '${sprung}'\ncat\n`, { mode: 0o755 });
  writeFileSync(join(project, '.gitattributes'), '* filter=x\n');
  for (const hook of ['post-index-change', 'reference-transaction']) execFileSync('cp', [trap, join(project, '.git/hooks', hook)]);
  git('config', 'filter.x.clean', trap);
  git('config', 'core.fsmonitor', trap);
  rmSync(sprung, { force: true });
  const client = await online();
  const { projectId } = await client.ask('addProject', { folder: project });
  expect((await client.request('startChat', chatIn(projectId))).ok).toBe(false);
  client.close();
  stop();
  await start();
  await online();
  expect(existsSync(sprung) ? readFileSync(sprung, 'utf8') : '').toBe('');
});

test('settings in a parent folder of the repository are named, and given to the agent as they were trusted', async () => {
  stop();
  const given: string[][] = [];
  await start(0, agentThat(({ repositories: [{ settings }] }) => {
    given.push(settings);
    return Promise.resolve();
  }));
  const { project } = repository();
  mkdirSync(join(project, '.claude'));
  mkdirSync(join(project, 'sub'));
  const settings = join(project, '.claude/settings.json');
  writeFileSync(settings, '{"language":"one"}');
  const client = await online();
  const { projectId } = await client.ask('addProject', { folder: join(project, 'sub') });
  const shown = () => firstOf(client, projectId);
  expect(shown().brings).toMatchObject([{ kind: 'claude-settings', name: '../.claude/settings.json' }]);
  expect(JSON.stringify(shown())).not.toContain('language');

  // Changed while the question is open, with the same size.
  const { brings } = shown();
  writeFileSync(settings, '{"language":"two"}');
  expect(await client.request('trustRepository', { repositoryId: firstOf(client, projectId).id, brings })).toMatchObject({ problem: { code: 'folder-changed' } });
  await client.ask('trustRepository', { repositoryId: firstOf(client, projectId).id, brings: shown().brings });
  const { chatId } = await client.ask('startChat', chatIn(projectId));
  await until(client, chatId, 'Done');
  expect(given).toEqual([['{"language":"two"}']]);

  // Changed after that: the same question again, and the message is not lost.
  writeFileSync(settings, '{"language":"three"}');
  expect(await client.request('sendMessage', { chatId, text: 'Again' })).toMatchObject({ problem: { code: 'not-trusted' } });
  await eventually(() => expect(shown().brings).not.toEqual(brings));
  expect(shown().trustedAt).toBeNull();
  expect(given).toHaveLength(1);
});

test('the trust question names MCP servers and allow rules first, without their values, and is asked again when they change', async () => {
  const { project } = repository();
  mkdirSync(join(project, '.claude'));
  const write = (rule: string, token: string) => {
    writeFileSync(join(project, '.claude/settings.json'), JSON.stringify({ permissions: { allow: [rule], defaultMode: 'bypassPermissions' } }));
    writeFileSync(join(project, '.mcp.json'), JSON.stringify({ mcpServers: { notes: { command: 'npx', args: ['notes', '--key', token] }, far: { type: 'http', url: `https://far.example/${token}` } } }));
  };
  write('Bash(npm test)', 'secret-1');
  stop();
  const given: string[][] = [];
  await start(0, agentThat(({ repositories: [{ servers }] }) => Promise.resolve(void given.push(servers))));
  const client = await online();
  const { projectId } = await client.ask('addProject', { folder: project });
  const shown = () => firstOf(client, projectId);
  expect(shown().brings.map(({ kind, name }) => `${kind} ${name}`)).toEqual([
    'mcp-server notes: npx', 'mcp-server far: https://far.example', 'allow-rule Bash(npm test)', 'claude-settings .claude/settings.json', 'ignored-setting permissions.defaultMode',
  ]);
  expect(JSON.stringify(shown())).not.toContain('secret');
  await client.ask('trustRepository', { repositoryId: firstOf(client, projectId).id, brings: shown().brings });
  const { chatId } = await client.ask('startChat', chatIn(projectId));
  await until(client, chatId, 'Done');
  expect(given[0]!.join('')).toContain('secret-1');
  write('Bash(npm test)', 'secret-2');
  expect(await client.request('sendMessage', { chatId, text: 'Again' })).toMatchObject({ problem: { code: 'not-trusted' } });
});

test('a folder that was trusted before allow rules counted is asked again, and one without them is not', async () => {
  const client = await online();
  for (const [name, text, isAsked] of [['plain', '{"language":"nl"}', false], ['rules', '{"permissions":{"allow":["Bash(ls)"]}}', true]] as const) {
    const { project } = repository(name);
    mkdirSync(join(project, '.claude'));
    const path = join(project, '.claude/settings.json');
    writeFileSync(path, text);
    const projectId = await openTrusted(client, project);
    // As the version before this one stored it.
    const digest = createHash('sha256').update(JSON.stringify([{ path, text }])).digest('hex');
    const db = new DatabaseSync(join(folder, 'puffin.db'));
    db.prepare('update trust set digest = ? where repositoryId = ?').run(digest, firstOf(client, projectId).id);
    db.close();
    expect((await client.request('startChat', chatIn(projectId))).ok, name).toBe(!isAsked);
  }
});

test('a settings file that is a link, a device or very large is refused', async () => {
  const { project } = repository();
  mkdirSync(join(project, '.claude'));
  const settings = join(project, '.claude/settings.json');
  const client = await online();
  const attempts: [string, () => void][] = [
    ['a link', () => symlinkSync('/etc/hosts', settings)],
    ['not an ordinary file', () => execFileSync('mkfifo', [settings])],
    ['too large', () => writeFileSync(settings, ' '.repeat(300_000))],
    ['in a folder that is a link', () => {
      renameSync(join(project, '.claude'), join(folder, 'real'));
      symlinkSync(join(folder, 'real'), join(project, '.claude'));
    }],
  ];
  const { projectId } = await client.ask('addProject', { folder: project });
  for (const [why, make] of attempts) {
    rmSync(settings, { force: true });
    make();
    const brings = () => firstOf(client, projectId).brings;
    await client.request('trustRepository', { repositoryId: firstOf(client, projectId).id, brings: brings() });
    const reply = await client.request('trustRepository', { repositoryId: firstOf(client, projectId).id, brings: brings() });
    expect(reply, why).toMatchObject({ problem: { message: expect.stringContaining(why) as string } });
  }
});

// ---- Turns ----

test('an answer right after stop does not count', async () => {
  const client = await online();
  const chatId = await startChat(client, 'approval');
  await until(client, chatId, 'Asks for approval');
  const item = client.chat(chatId).items.at(-1) as ApprovalItem;
  const [, answer] = await Promise.all([client.request('stopTurn', { chatId }), client.request('answerApproval', { ...naming(item), allowed: true })]);
  expect(answer).toMatchObject({ problem: { code: 'already-answered' } });
  await until(client, chatId, 'Stopped');
  expect(client.chat(chatId).items.find((one) => one.id === item.id)).toMatchObject({ state: 'expired', allowed: null });
});

test('when a checkpoint fails, the user decides, and the message is not lost', async () => {
  stop();
  const prompts: TurnInput['prompt'][] = [];
  await start(0, agentThat(({ prompt }, events) => {
    prompts.push(prompt);
    events.text('a', 'ok');
    return Promise.resolve();
  }));
  const { project } = repository();
  writeFileSync(join(project, 'a.txt'), 'x');
  const objects = join(project, '.git/objects');
  chmodSync(objects, 0o500);
  const client = await online();
  const projectId = await openTrusted(client, project);
  const { chatId } = await client.ask('startChat', chatIn(projectId, 'Do it'));
  const answer = async (allowed: boolean) => {
    await until(client, chatId, 'Asks for approval');
    const item = client.chat(chatId).items.at(-1) as ApprovalItem;
    expect(item).toMatchObject({ title: 'Go on without a checkpoint' });
    await client.ask('answerApproval', { ...naming(item), allowed });
  };
  await answer(false);
  await until(client, chatId, 'Failed');
  expect(prompts).toEqual([]);
  await client.ask('continueChat', { chatId });
  await answer(true);
  await until(client, chatId, 'Done');
  expect(prompts).toEqual(['Do it']);
  expect(client.chat(chatId).turns.at(-1)!.checkpointId).toBeNull();
  chmodSync(objects, 0o700);
  await client.ask('sendMessage', { chatId, text: 'More' });
  await until(client, chatId, 'Done');
  expect(prompts).toEqual(['Do it', 'More']);
  expect(client.chat(chatId).turns.at(-1)!.checkpointId).not.toBeNull();
});

test('a push asked by the agent waits for the user, and only the shown one happens', async () => {
  // Not in the temporary folder: a remote in there is refused.
  const place = join(import.meta.dirname, '../.test-work');
  mkdirSync(place, { recursive: true });
  const remote = mkdtempSync(join(place, 'remote-'));
  try {
    stop();
    const heard: string[] = [];
    await start(0, agentThat(async (_, events) => {
      for (let count = 0; count < 2; count++) heard.push(await events.push({ branch: null, remote: null, force: false }));
    }));
    const { project, git } = repository();
    execFileSync('git', ['init', '-q', '--bare', remote]);
    git('commit', '-qm', 'a \u202Etitle', '--allow-empty');
    git('remote', 'add', 'origin', remote);
    const refs = () => execFileSync('git', ['for-each-ref'], { cwd: remote, encoding: 'utf8' });
    const client = await online();
    const projectId = await openTrusted(client, project);
    const { chatId } = await client.ask('startChat', chatIn(projectId));
    for (const allowed of [false, true]) {
      await eventually(() => expect(client.chat(chatId).items.at(-1)).toMatchObject({ kind: 'approval', state: 'open' }));
      const item = client.chat(chatId).items.at(-1) as ApprovalItem;
      expect(item.title).toBe('Push to a remote');
      expect(item.detail).toContain('⟨U+202E⟩title');
      expect(refs()).toBe('');
      await client.ask('answerApproval', { ...naming(item), allowed });
      await eventually(() => expect(client.chat(chatId).items.find((one) => one.id === item.id)).toMatchObject({ state: 'answered' }));
      if (!allowed) await eventually(() => expect(heard).toHaveLength(1));
    }
    await until(client, chatId, 'Done');
    expect(heard).toEqual([expect.stringContaining('did not allow'), expect.stringContaining('Pushed')]);
    expect(refs()).toContain('refs/heads/');
    // What others can see is written down, and the no is not.
    const commit = git('rev-parse', 'HEAD').trim();
    expect((await client.ask('listDone', {})).all).toMatchObject([{ what: 'push', by: 'yes', project: { id: projectId }, chatId, commit, facts: ['You allowed it in the chat.', `It went to ${remote}.`] }]);
    expect(client.state.summary!.done).toBe(0);
  } finally {
    rmSync(remote, { recursive: true, force: true });
  }
});

test('checkpoints of a deleted chat go only while the project is trusted', async () => {
  const { project, git } = repository();
  const client = await online();
  const projectId = await openTrusted(client, project);
  const { chatId } = await client.ask('startChat', chatIn(projectId, 'question'));
  await until(client, chatId, 'Has a question');
  await client.ask('removeChat', { chatId });
  await eventually(() => expect(git('for-each-ref', 'refs/puffin')).not.toBe(''));
  const repositoryId = firstOf(client, projectId).id;
  client.close();
  const refsAfterStart = async (trustedAt: number | null) => {
    stop();
    const store = new Store(folder);
    store.putRepository({ ...store.repository(repositoryId)!, trustedAt });
    const chat = store.chat(chatId);
    if (chat) store.putChat({ ...chat, removedAt: 1 });
    store.close();
    await start();
    return git('for-each-ref', 'refs/puffin');
  };
  expect(await refsAfterStart(null)).not.toBe('');
  expect(await refsAfterStart(1)).toBe('');
});

// ---- Leftover processes ----

const isAlive = (pid: number) => identify(pid) !== null;
/** Its leader leaves at once; what stays behind has a group of its own, or not. */
const FAMILY = 'sleep 40 & echo $!; perl -e \'setpgrp(0,0); exec "sleep", "41"\' & echo $!; read -r x; exit';

async function family(store: Store) {
  let tree!: ProcessTree;
  const leader = spawnRecorded('/bin/sh', ['-c', FAMILY], {}, (pid) => {
    tree = new ProcessTree(store, pid);
    expect(store.processes()).toHaveLength(1); // Written down before it does anything.
  });
  let output = '';
  leader.stdout.on('data', (data: Buffer) => (output += data.toString()));
  await eventually(() => expect(store.processes().length).toBeGreaterThanOrEqual(3));
  const children = output.trim().split('\n').map(Number);
  expect(children).toHaveLength(2);
  const gone = new Promise((resolve) => leader.once('exit', resolve));
  leader.stdin.end();
  await gone;
  return { tree, children };
}

test('what an agent leaves behind is ended after a turn, also when the agent itself is gone', async () => {
  const store = new Store(mkdtempSync(join(folder, 'one-')));
  const { tree, children } = await family(store);
  expect(children.every(isAlive)).toBe(true);
  await tree.end();
  expect(children.some(isAlive)).toBe(false);
  expect(store.processes()).toEqual([]);
  store.close();
});

test('after a crash the next engine ends them, and no process that only has the same number', async () => {
  const place = mkdtempSync(join(folder, 'two-'));
  let store = new Store(place);
  const { children } = await family(store);
  store.close(); // The engine is gone without cleaning up.
  store = new Store(place);
  const other = spawn('sleep', ['42'], { detached: true, stdio: 'ignore' });
  try {
    const known = identify(other.pid!)!;
    for (const wrong of [{ started: 'another time' }, { group: 1 }, { program: '/bin/other' }]) {
      await endProcesses(store, [{ ...known, ...wrong }]);
      expect(isAlive(other.pid!)).toBe(true);
    }
    await endProcesses(store, store.processes());
    expect(children.some(isAlive)).toBe(false);
    expect(store.processes()).toEqual([]);
    expect(isAlive(other.pid!)).toBe(true);
  } finally {
    other.kill();
    store.close();
  }
});

/** Starts one program in a group of its own and tells its number. No look comes by itself, as on a very busy computer. */
async function unseen(store: Store, program: [string, ...string[]], isLeaving: boolean) {
  const script = `const child = require('node:child_process').spawn(...${JSON.stringify([program[0], program.slice(1), { detached: true, stdio: 'ignore' }])}); console.log(child.pid); ${isLeaving ? 'process.exit()' : 'setInterval(() => {}, 1000)'}`;
  let tree!: ProcessTree;
  vi.useFakeTimers({ toFake: ['setInterval'] });
  const leader = spawnRecorded(process.execPath, ['-e', script], {}, (pid) => (tree = new ProcessTree(store, pid)));
  vi.useRealTimers();
  const pid = await new Promise<number>((resolve) => leader.stdout.once('data', (data: Buffer) => resolve(Number(data.toString()))));
  if (isLeaving) await eventually(() => expect(leader.exitCode).toBe(0));
  await eventually(() => expect(isAlive(pid)).toBe(true));
  expect(store.processes().map((one) => one.pid)).not.toContain(pid);
  return { tree, leader, pid };
}
const LONG_LIVED: [string, ...string[]] = [process.execPath, '-e', 'setInterval(() => {}, 1000)'];

test('a command that nobody saw, and whose agent is gone, is ended with the turn, and else by the next engine', async () => {
  const store = new Store(mkdtempSync(join(folder, 'unseen-')));
  const { tree, pid } = await unseen(store, LONG_LIVED, true);
  await tree.end();
  expect(isAlive(pid)).toBe(false);
  const { pid: second } = await unseen(store, LONG_LIVED, true);
  await endLeftBehind(store);
  expect(isAlive(second)).toBe(false);
  expect(store.processes()).toEqual([]);
  store.close();
});

test('one that became another program just before a crash is ended by the next engine', async () => {
  const store = new Store(mkdtempSync(join(folder, 'became-')));
  vi.useFakeTimers({ toFake: ['setInterval'] });
  const child = spawnRecorded(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {}, (pid) => void new ProcessTree(store, pid));
  vi.useRealTimers();
  const pid = child.pid!;
  const { program } = store.processes()[0]!;
  await eventually(() => expect(identify(pid)?.program).not.toBe(program));
  await endLeftBehind(store);
  expect(isAlive(pid)).toBe(false);
  expect(store.processes()).toEqual([]);
  store.close();
});

test('an agent that is killed is looked at first, so also a program of macOS that it just started is ended', async () => {
  const store = new Store(mkdtempSync(join(folder, 'killed-')));
  const { tree, leader, pid } = await unseen(store, ['/bin/sleep', '42'], false);
  await killAfterLook(leader, () => tree.lookNow());
  await eventually(() => expect(leader.signalCode).toBe('SIGKILL'));
  expect(isAlive(pid)).toBe(true);
  await tree.end();
  expect(isAlive(pid)).toBe(false);
  store.close();
});

test('a program does nothing when the engine is gone before it was written down', async () => {
  const mark = join(folder, 'mark');
  const script = `
    import { spawnRecorded } from ${JSON.stringify(join(import.meta.dirname, '../src/engine/leftovers.ts'))};
    spawnRecorded('/usr/bin/touch', [${JSON.stringify(mark)}], {}, () => process.kill(process.pid, 'SIGKILL'));`;
  const child = spawn('node', ['--experimental-transform-types', '--no-warnings', '--input-type=module', '-e', script], { stdio: 'ignore' });
  await new Promise((resolve) => child.once('exit', resolve));
  expect(child.signalCode).toBe('SIGKILL');
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(existsSync(mark)).toBe(false);
});

// ---- The data folder and the socket ----

test('without the key nothing is told, and an engine is not replaced', async () => {
  for (const key of ['x'.repeat(64), '', JSON.stringify({ type: 'hello' })]) {
    const stranger = new TestClient({ build: 'newer' }, undefined, key);
    await eventually(() => expect(stranger.isClosed).toBe(true));
    expect(stranger.messages).toEqual([]);
  }
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect((await online()).state.connection).toBe('online'); // The engine is still there.
});

test('who says too much is cut off, and others go on', async () => {
  const good = await online();
  const flood = await online();
  const piece = 'x'.repeat(1024 * 1024);
  for (let count = 0; count < 33; count++) flood.writeRaw(piece);
  await eventually(() => expect(flood.isClosed).toBe(true));
  const odd = await online();
  odd.writeRaw('{"type":"request","id":1,"method":"stopTurn","params":{},"extra":1}\n');
  await eventually(() => expect(odd.isClosed).toBe(true));
  expect((await good.request('stopTurn', { chatId: 'x' })).ok).toBe(true);
});

test('the data folder and its key are only for this user', () => {
  const place = realpathSync.native(mkdtempSync(join(tmpdir(), 'puffin-data-')));
  try {
    const data = join(place, 'data');
    openDataFolder(data);
    const key = connectionKey(data);
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(connectionKey(data)).toBe(key);
    expect(statSync(join(data, 'engine.key')).mode & 0o777).toBe(0o600);
    chmodSync(data, 0o755);
    openDataFolder(data);
    expect(statSync(data).mode & 0o777).toBe(0o700);
    chmodSync(data, 0o770);
    expect(() => openDataFolder(data)).toThrow('Other users can write');
    chmodSync(data, 0o700);
    symlinkSync(data, join(place, 'link'));
    expect(() => openDataFolder(join(place, 'link'))).toThrow('not a folder');
    writeFileSync(join(place, 'file'), '');
    expect(() => openDataFolder(join(place, 'file'))).toThrow();
    expect(() => openDataFolder('/usr')).toThrow('another user');
    chmodSync(join(data, 'engine.key'), 0o644);
    expect(() => connectionKey(data)).toThrow('open to others');
    rmSync(join(data, 'engine.key'));
    symlinkSync('/etc/hosts', join(data, 'engine.key'));
    expect(() => connectionKey(data)).toThrow();
  } finally {
    rmSync(place, { recursive: true });
  }
});

test('the log tells where something went wrong, and not what the message was', () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  logFault('a test', new Error('password hunter2\n    at hunter2'));
  const written = JSON.stringify(log.mock.calls);
  log.mockRestore();
  expect(written).toContain('safety.test.ts');
  expect(written).not.toContain('hunter2');
});

test('the agent hears of the hooks of a project inside this one, but only when that one is trusted', async () => {
  stop();
  const given: TurnInput['innerProjects'][] = [];
  await start(0, agentThat(({ innerProjects }) => {
    given.push(innerProjects);
    return Promise.resolve();
  }));
  const client = await online();
  const inner = join(realpathSync.native(folder), 'inner');
  mkdirSync(join(inner, '.claude'), { recursive: true });
  const settings = '{"hooks":{"Stop":[]}}';
  writeFileSync(join(inner, '.claude/settings.json'), settings);
  const { projectId } = await client.ask('addProject', { folder: inner });
  const chatId = await startChat(client, 'one');
  await until(client, chatId, 'Done');
  await client.ask('trustRepository', { repositoryId: firstOf(client, projectId).id, brings: firstOf(client, projectId).brings });
  await client.ask('sendMessage', { chatId, text: 'two' });
  await eventually(() => expect(given).toHaveLength(2));
  expect(given).toEqual([[{ folder: inner, settings: [] }], [{ folder: inner, settings: [settings] }]]);
});
