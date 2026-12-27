import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, onTestFinished, test } from 'vitest';
import { FakeAgent } from '../src/engine/agents/fake.ts';
import { rescue } from '../src/engine/rescue.ts';
import { ScriptedCopies } from '../src/engine/scripted-copies.ts';
import { Store } from '../src/engine/store.ts';
import type { EnginePlugin, Host } from '../src/plugin-api/index.ts';
import { manifest, schedules as contract } from '../src/plugins/schedules/contract.ts';
import { schedulesPlugin } from '../src/plugins/schedules/engine.ts';
import { KEEP_DONE, Manifest, type ApprovalItem, type Done } from '../src/protocol/index.ts';
import { agentThat, eventually, folder, naming, online, openTrusted, start, stop, until } from './engine-client.ts';

// What was done is written down, for "For your information". `summaries.test.ts` has when the user hears of it.

const DAY = 24 * 60 * 60_000;
const one = (id: string, more: Partial<Done> = {}): Done => ({ id, at: Date.now(), what: 'run', by: 'itself', project: null, chatId: null, source: null, about: null, url: null, commit: null, facts: [], ...more });
const dataFolder = () => {
  const data = mkdtempSync(join(tmpdir(), 'puffin-done-'));
  onTestFinished(() => rmSync(data, { recursive: true, force: true }));
  return data;
};

test('a scheduled run is there when it went well, with what came of it, and only its first turn', async () => {
  stop();
  const copies = new ScriptedCopies(0);
  await start(0, new FakeAgent(0, 'fake', copies), undefined, () => copies, [schedulesPlugin()]);
  let client = await online();
  const projectId = await openTrusted(client, folder);
  const run = async (name: string, text: string, status: string) => {
    const { scheduleId } = await client.call({ manifest, contract }, 'save', { name, text, projectId, agentId: 'fake', modelId: 'fake-large', effortId: null, modeId: 'edits', limit: null, when: { kind: 'days', days: [1], time: '09:00' } });
    const { chatId } = await client.call({ manifest, contract }, 'runNow', { scheduleId });
    await until(client, chatId, status);
    return chatId;
  };
  const quiet = await run('Read the errors', 'long', 'Done');
  const busy = await run('Look for old packages', 'A job', 'Ready to accept');
  await run('Fails', 'error', 'Failed');
  await client.ask('sendMessage', { chatId: quiet, text: 'long' });
  await until(client, quiet, 'Done');

  const all = [
    { what: 'run', by: 'itself', project: { id: projectId }, chatId: busy, about: 'Look for old packages', facts: ['Its work waits for you.'] },
    { what: 'run', by: 'itself', project: { id: projectId }, chatId: quiet, about: 'Read the errors', facts: ['It changed nothing.'] },
  ];
  expect((await client.ask('listDone', {})).all).toMatchObject(all);
  expect(client.messages.flatMap((one) => (one.type === 'change' && one.change.type === 'done' ? [one.change.done.about] : []))).toEqual(['Read the errors', 'Look for old packages']);
  await eventually(() => expect(client.state.summary!.done).toBe(2));
  client.close();
  stop();
  await start();
  client = await online();
  expect((await client.ask('listDone', {})).all).toMatchObject(all);
  expect(client.state.summary!.done).toBe(2);
});

test('a scheduled run in the folder itself says what it changed there, because nothing waits', async () => {
  stop();
  await start(0, new FakeAgent(0, 'fake'), undefined, undefined, [schedulesPlugin()]);
  const client = await online();
  const projectId = await openTrusted(client, folder);
  const { scheduleId } = await client.call({ manifest, contract }, 'save', { name: 'Packages', text: 'Hello', projectId, agentId: 'fake', modelId: 'fake-large', effortId: null, modeId: 'edits', limit: null, when: { kind: 'days', days: [1], time: '09:00' } });
  const { chatId } = await client.call({ manifest, contract }, 'runNow', { scheduleId });
  await until(client, chatId, 'Done');
  expect((await client.ask('listDone', {})).all).toMatchObject([{ what: 'run', facts: [expect.stringMatching(/^It changed \d files? in the folder\.$/)] }]);
});

test('a yes to a command that sends something is there, and a no is not', async () => {
  const client = await online();
  const projectId = await openTrusted(client, folder);
  await client.ask('updateRepository', { repositoryId: client.state.repositories[0]!.id, sandbox: false });
  const { chatId } = await client.ask('startChat', { projectId, agentId: 'fake', modelId: 'fake-large', effortId: null, text: 'push' });
  for (const allowed of [false, true]) {
    await until(client, chatId, 'Asks for approval');
    await client.ask('answerApproval', { ...naming(client.chat(chatId).items.findLast((item): item is ApprovalItem => item.kind === 'approval')!), allowed });
    await until(client, chatId, 'Done');
    if (!allowed) await client.ask('sendMessage', { chatId, text: 'push' });
  }
  expect((await client.ask('listDone', {})).all).toMatchObject([{ what: 'command', by: 'yes', chatId, about: 'git push origin main', facts: ['It pushes to a remote.', 'You allowed it in the chat.', 'It ended without an error. Puffin did not look at what others got.'] }]);
});

test('a command that sends something is there in Full access too, but not when it failed or had no way out', async () => {
  const tell = agentThat(async (_, events) => {
    const step = (key: string, detail: string, state: 'done' | 'failed', isEndKnown?: boolean) => {
      const one = { action: 'command' as const, title: 'Run a command', detail, output: null };
      events.step(key, { ...one, state: 'working' });
      events.step(key, { ...one, state }, isEndKnown);
      events.step(key, { ...one, state }, isEndKnown); // Again, as when its output comes later.
    };
    step('a', 'git push https://user:hidden-word@example.com/garden.git main', 'done');
    step('b', 'git push', 'failed');
    step('c', 'npm test', 'done');
    step('d', "/bin/zsh -lc 'gh pr create --fill'", 'done', false);
    events.step('e', { action: 'other', title: 'Look at git push', detail: 'git push', output: null, state: 'done' });
    await Promise.resolve();
  });
  stop();
  await start(0, tell);
  const client = await online();
  const projectId = await openTrusted(client, folder);
  const go = async () => {
    const { chatId } = await client.ask('startChat', { projectId, agentId: 'fake', modelId: 'fake-large', effortId: null, modeId: 'full', text: 'Go.' });
    await until(client, chatId, 'Done');
    return chatId;
  };
  await client.ask('updateRepository', { repositoryId: client.state.repositories[0]!.id, sandbox: true });
  await go();
  expect((await client.ask('listDone', {})).all).toEqual([]);
  await client.ask('updateRepository', { repositoryId: client.state.repositories[0]!.id, sandbox: false });
  const chatId = await go();
  const { all } = await client.ask('listDone', {});
  expect(all).toHaveLength(2);
  expect(all).toEqual(expect.arrayContaining([
    expect.objectContaining({ what: 'command', by: 'itself', chatId, about: 'git push https://•••@example.com/garden.git main', facts: [expect.stringContaining('push'), 'Nobody was asked about it.', 'It ended without an error. Puffin did not look at what others got.'] }),
    expect.objectContaining({ about: expect.stringContaining('gh pr create --fill') as string, facts: ['It can change something on GitHub.', 'Nobody was asked about it.', 'It went on in the background. Puffin does not know how it ended.'] }),
  ]));
  expect(JSON.stringify(all)).not.toContain('hidden-word');
});

test('what a plugin did goes in together with what the plugin stores, and once', async () => {
  let host!: Host;
  const plugin: EnginePlugin = {
    manifest: Manifest.parse({ id: 'sender', name: 'Sender', description: '', version: '1', api: 1 }),
    contract: { calls: {}, topics: {} },
    start(given) {
      host = given;
      return { calls: {}, topics: {}, stop() {} };
    },
  };
  stop();
  await start(0, new FakeAgent(0), undefined, undefined, [plugin]);
  const client = await online();
  const push = { id: 'push-1', what: 'push' as const, by: 'itself' as const, projectId: null, url: 'https://github.com/a/b/pull/1', facts: ['Round 1.'] };
  host.did(push, { 'out:1': 'done' });
  host.did({ ...push, facts: ['Again.'] }, { 'out:1': 'again' });
  expect(host.store.get('out:1')).toBe('again');
  expect(() => host.did({ ...push, id: 'push-2' }, { 'out:2': 1n })).toThrow();
  expect((await client.ask('listDone', {})).all).toMatchObject([{ id: 'sender:push-1', project: null, chatId: null, commit: null, facts: ['Round 1.'] }]);
});

test('what was not known is corrected in its own place, as one', () => {
  const store = new Store(dataFolder());
  onTestFinished(() => store.close());
  const at = Date.now() - DAY;
  store.putDone(one('a', { at, facts: ['Not known.'] }));
  store.putDone(one('b'));
  const told: Done[] = [];
  store.onChange = ({ change }) => void (change.type === 'done' && told.push(change.done));
  store.did({ id: 'a', what: 'run', by: 'itself', projectId: null, facts: ['It is there.'], corrects: true });
  store.did({ id: 'a', what: 'run', by: 'itself', projectId: null, facts: ['Again.'] });
  expect(store.done()).toMatchObject([{ id: 'b' }, { id: 'a', at, facts: ['It is there.'] }]);
  expect(told).toEqual([store.done()[1]]);
});

test('it goes after a month', () => {
  const store = new Store(dataFolder());
  onTestFinished(() => store.close());
  const now = Date.now();
  for (const days of [0, 29, 31]) store.putDone(one(`${days}`, { at: now - days * DAY }));
  expect(store.done().map(({ id }) => id)).toEqual(['0', '29']);
  store.purgeRemoved(now);
  expect(store.countDone(0)).toBe(2);
  store.purgeRemoved(now - DAY + KEEP_DONE);
  expect(store.countDone(0)).toBe(1);
});

test('a rescue of a damaged database keeps it, and says when a part is lost', () => {
  for (const isDamaged of [false, true]) {
    const data = dataFolder();
    const before = new Store(data);
    for (const id of ['a', 'b']) before.putDone(one(id));
    before.close();
    const db = new DatabaseSync(join(data, 'puffin.db'));
    if (isDamaged) db.exec(`update done set body = '{}' where id = 'a'`);
    db.close();
    expect(rescue(data).isComplete).toBe(!isDamaged);
    const store = new Store(data);
    expect(store.done().map(({ id }) => id).sort()).toEqual(isDamaged ? ['b'] : ['a', 'b']);
    store.close();
  }
});
