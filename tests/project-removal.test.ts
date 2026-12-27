import { chmodSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { purgeProjects } from '../src/engine/projects.ts';
import { Store } from '../src/engine/store.ts';
import { manifest, schedules as contract } from '../src/plugins/schedules/contract.ts';
import { schedulesPlugin } from '../src/plugins/schedules/engine.ts';
import { FakeAgent } from '../src/engine/agents/fake.ts';
import { aChat, aProject, aRepository } from './records.ts';
import { gitIn } from './git-in.ts';
import { eventually, folder, online, openTrusted, start, stop, until, type TestClient } from './engine-client.ts';

const DAY = 24 * 60 * 60 * 1000;
const plugin = { manifest, contract };
const place = (name: string) => {
  const path = join(folder, name);
  mkdirSync(path, { recursive: true });
  return path;
};
const repository = (name: string) => {
  const path = place(name);
  gitIn(path, 'init', '-q');
  gitIn(path, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'start');
  return path;
};
const chatIn = async (client: TestClient, projectId: string, text = 'Hello') => (await client.ask('startChat', { projectId, agentId: 'fake', modelId: 'fake-large', effortId: null, text })).chatId;
const names = (client: TestClient) => client.state.projects.map(({ name }) => name);

test('it goes with its chats and comes back with them, and nothing in the folder changes', async () => {
  const client = await online();
  const garden = place('garden');
  writeFileSync(join(garden, 'seeds.txt'), 'dill');
  const projectId = await openTrusted(client, garden);
  const other = await openTrusted(client, place('other'));
  const [done, asks, elsewhere] = [await chatIn(client, projectId), await chatIn(client, projectId, 'approval'), await chatIn(client, other)];
  await until(client, done, 'Done');
  await until(client, asks, 'Asks for approval');
  await until(client, elsewhere, 'Done');

  await client.ask('removeProject', { projectId });
  expect(names(client)).toEqual(['other']);
  expect([...client.state.chats.keys()]).toEqual([elsewhere]);
  expect(readdirSync(garden)).toEqual(['seeds.txt']);
  expect(readFileSync(join(garden, 'seeds.txt'), 'utf8')).toBe('dill');
  expect(await client.request('startChat', { projectId, agentId: 'fake', modelId: 'fake-large', effortId: null, text: 'x' })).toMatchObject({ problem: { code: 'not-found' } });
  expect(await client.request('sendMessage', { chatId: done, text: 'x' })).toMatchObject({ problem: { code: 'not-found' } });
  expect(await client.request('removeProject', { projectId })).toMatchObject({ problem: { code: 'not-found' } });

  await client.ask('restoreProject', { projectId });
  expect(names(client)).toEqual(['garden', 'other']); // Where it was.
  expect([...client.state.chats.keys()].sort()).toEqual([done, asks, elsewhere].sort());
  await until(client, asks, 'Stopped');
});

test('a chat does not come back without its project, and a repository of another project keeps its settings', async () => {
  const client = await online();
  const projectId = await openTrusted(client, repository('garden'));
  const other = await openTrusted(client, repository('other'));
  const shared = client.state.repositories.find(({ name }) => name === 'garden')!.id;
  const [own] = client.state.projects.find(({ id }) => id === other)!.repositories;
  await client.ask('updateProject', { projectId: other, repositories: [own!, { repositoryId: shared, access: 'read' }] });
  await client.ask('updateRepository', { repositoryId: shared, sandbox: true });
  const chatId = await chatIn(client, projectId);
  await until(client, chatId, 'Done');
  await client.ask('removeChat', { chatId });
  await client.ask('removeProject', { projectId });
  expect(await client.request('restoreChat', { chatId })).toMatchObject({ problem: { code: 'invalid', message: 'The project of this chat was removed too.' } });
  expect(client.state.projects).toMatchObject([{ id: other, repositories: [own, { repositoryId: shared }] }]);
  expect(client.state.repositories.find(({ id }) => id === shared)).toMatchObject({ sandbox: true, trustedAt: expect.any(Number) as unknown });
  await client.ask('restoreProject', { projectId });
  await client.ask('restoreChat', { chatId });
  expect([...client.state.chats.keys()]).toEqual([chatId]);
});

test('a chat that is removed while its agent works does not come back when that turn ends', async () => {
  const client = await online();
  const chatId = await chatIn(client, await openTrusted(client, place('garden')), 'approval');
  await until(client, chatId, 'Asks for approval');
  const from = client.messages.length;
  await client.ask('removeChat', { chatId });
  await eventually(() => expect(client.messages.slice(from).filter((one) => one.type === 'change' && one.change.type === 'chat-removed').length).toBeGreaterThan(1)); // The turn ended.
  expect(client.state.chats.size).toBe(0);
});

test('the same folder brings it back with its chats, also after a restart, and a chat that was removed before stays away', async () => {
  let client = await online();
  const garden = place('garden');
  const projectId = await openTrusted(client, garden);
  const [before, one, two] = [await chatIn(client, projectId), await chatIn(client, projectId), await chatIn(client, projectId)];
  for (const id of [before, one, two]) await until(client, id, 'Done');
  await client.ask('updateProject', { projectId, notes: 'Mind the frost.' });
  await client.ask('removeChat', { chatId: before });
  await client.ask('removeProject', { projectId });
  client.close();
  stop();
  await start();
  client = await online();
  expect([client.state.projects, client.state.chats.size]).toEqual([[], 0]);
  expect(await client.ask('addProject', { folder: garden })).toEqual({ projectId });
  expect(client.state.projects).toMatchObject([{ notes: 'Mind the frost.' }]);
  expect([...client.state.chats.keys()].sort()).toEqual([one, two].sort());
});

test('what goes on in it is said before', async () => {
  const client = await online();
  const projectId = await openTrusted(client, place('garden'));
  const look = () => client.ask('lookAtProject', { projectId });
  expect(await look()).toEqual({ goesOn: [], stops: false });
  const work = await chatIn(client, projectId, 'A job on the date');
  await until(client, work, 'Ready to accept');
  expect(await look()).toEqual({ goesOn: ['“A job on the date” has work that you did not accept.'], stops: false });
  for (let count = 0; count < 2; count++) await until(client, await chatIn(client, projectId, 'approval'), 'Asks for approval');
  await until(client, await chatIn(client, await openTrusted(client, place('other')), 'approval'), 'Asks for approval');
  expect(await look()).toEqual({ goesOn: ['2 agents are at work. They stop.', '“A job on the date” has work that you did not accept.'], stops: true });
});

test('its schedules stop with it, are named before, and come back turned off', async () => {
  stop();
  await start(0, new FakeAgent(0), undefined, undefined, [schedulesPlugin()]);
  const client = await online();
  await eventually(() => expect(client.state.agents).toHaveLength(1));
  const list = await client.watch(plugin, 'list', {});
  const ids: string[] = [];
  const garden = place('garden');
  for (const path of [garden, place('other')]) {
    const projectId = await openTrusted(client, path);
    ids.push(projectId);
    const { scheduleId } = await client.call(plugin, 'save', { name: path, text: 'Look', projectId, agentId: 'fake', modelId: 'fake-large', effortId: null, modeId: 'edits', limit: null, when: { kind: 'hours', every: 1, between: null, days: [1] } });
    await client.call(plugin, 'turn', { scheduleId, isOn: true });
  }
  const [projectId] = ids as [string];
  const shown = () => list.at(-1)!.schedules.map((one) => [ids.indexOf(one.projectId), one.isOn, one.needsUser]);
  expect(await client.ask('lookAtProject', { projectId })).toEqual({ goesOn: ['1 schedule is on. It stops.'], stops: true });
  await client.ask('removeProject', { projectId });
  await eventually(() => expect(shown()).toEqual([[1, true, false]]));
  await client.ask('restoreProject', { projectId });
  await eventually(() => expect(shown()).toEqual([[0, false, false], [1, true, false]]));
});

test('after two weeks it is forgotten with its chats and what the user allowed there, and a repository of another project keeps that', () => {
  const store = new Store(place('data'));
  const now = Date.now();
  const allowed = { trustedAt: 1, addresses: [{ address: 'garden.example', allowedAt: 1 }] };
  store.putRepository(aRepository('own', allowed));
  store.putRepository(aRepository('shared', allowed));
  const both = { repositories: ['own', 'shared'].map((repositoryId) => ({ repositoryId, access: 'change' as const })) };
  store.putProject(aProject('gone', { ...both, removedAt: now - 13 * DAY }));
  store.putProject(aProject('stays', { repositories: [both.repositories[1]!] }));
  store.putChat(aChat('with', 'gone', { removedAt: now - 13 * DAY, wentWithProject: true }));
  store.putChat(aChat('alone', 'gone', { removedAt: now - 13 * DAY }));
  store.purgeRemoved(now);
  expect(['with', 'alone'].map((id) => store.chat(id)?.id)).toEqual(['with', undefined]);
  const [gone] = store.allProjects();
  expect(store.purgeProject(gone!, () => false)).toBe(false);

  store.purgeRemoved(now + 2 * DAY);
  expect(store.chat('with')).toBeUndefined();
  expect(store.purgeProject(gone!, () => false)).toBe(true);
  expect(store.allProjects().map(({ id }) => id)).toEqual(['stays']);
  expect(store.repositories().map(({ id, trustedAt, addresses }) => [id, trustedAt, addresses.length])).toEqual([['own', null, 0], ['shared', 1, 1]]);
  store.close();
});

test('after two weeks a project whose folder is gone is forgotten too, with its trust, and one that cannot be looked at waits', () => {
  const store = new Store(place('data'));
  const shut = place('shut');
  const folders = { gone: join(folder, 'gone'), hidden: join(shut, 'garden'), there: place('there') };
  for (const [name, path] of Object.entries(folders)) {
    store.putRepository({ ...aRepository(name, { trustedAt: 1, addresses: [{ address: 'garden.example', allowedAt: 1 }] }), folder: path });
    store.setTrust(name, 'digest');
    store.putProject(aProject(name, { repositories: [{ repositoryId: name, access: 'change' }], removedAt: Date.now() - 15 * DAY }));
    store.addCheckpoint({ id: `of-${name}`, chatId: 'deleted', commit: 'c0ffee', createdAt: 1 }, name, path);
  }
  chmodSync(shut, 0);
  try {
    purgeProjects(store);
  } finally {
    chmodSync(shut, 0o700);
  }
  expect(store.allProjects().map(({ id }) => id)).toEqual(['hidden', 'there']);
  expect(store.repositories().map(({ id, trustedAt, addresses }) => [id, trustedAt, addresses.length, store.trust(id)])).toEqual([['gone', null, 0, null], ['hidden', 1, 1, 'digest'], ['there', 1, 1, 'digest']]);
  expect(store.oldCheckpoints().map(({ id }) => id)).toEqual(['of-hidden', 'of-there']);
  store.close();
});
