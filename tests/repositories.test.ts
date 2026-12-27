import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test, vi } from 'vitest';
import type { TurnInput } from '../src/engine/agents/agent.ts';
import { rescue } from '../src/engine/rescue.ts';
import { Store } from '../src/engine/store.ts';
import { repositoriesOf, type Params, type RepositoryItem, type ResultItem } from '../src/protocol/index.ts';
import { agentThat, eventually, firstOf, folder, naming, online, start, stop, type TestClient, until } from './engine-client.ts';
import { needsYou } from './records.ts';

// Projects and chats with several repositories, and what older versions stored.

/** A repository with one commit. */
function make(name: string, { commit = true } = {}) {
  const path = join(realpathSync.native(folder), name);
  mkdirSync(path);
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: path });
  git('init', '-q');
  writeFileSync(join(path, 'a.txt'), 'a\n');
  if (commit) {
    git('add', '.');
    git('commit', '-qm', 'start');
  }
  return path;
}

async function open(client: TestClient, path: string, trusts = true) {
  const { repositoryId } = await client.ask('openRepository', { folder: path });
  const { brings } = client.state.repositories.find(({ id }) => id === repositoryId)!;
  if (trusts) await client.ask('trustRepository', { repositoryId, brings });
  return repositoryId;
}

const agent = { agentId: 'fake', modelId: 'fake-large', effortId: null };
const result = (client: TestClient, chatId: string) => client.chat(chatId).items.findLast((item): item is ResultItem => item.kind === 'result')!;
const asked = (client: TestClient, chatId: string) => client.chat(chatId).items.findLast((item): item is RepositoryItem => item.kind === 'repository')!;

/** A project with a site to change and an API beside it. */
async function two(client: TestClient, access: 'change' | 'read' = 'change') {
  const [web, api] = [await open(client, make('web')), await open(client, make('api'))];
  const { projectId } = await client.ask('addProject', { folder: join(folder, 'web') });
  const repositories: Params<'startChat'>['repositories'] = [{ repositoryId: web, access: 'change' }, { repositoryId: api, access }];
  await client.ask('updateProject', { projectId, repositories, notes: 'The site calls the API.' });
  return { web, api, projectId };
}

test('a project with two repositories gives each chat a copy of both, and one result and one Accept for all', async () => {
  const client = await online();
  const { web, api, projectId } = await two(client);
  await client.ask('updateRepository', { repositoryId: api, test: 'fail' });
  const { chatId } = await client.ask('startChat', { projectId, ...agent, text: 'Change both' });
  await until(client, chatId, 'Tests failed');
  const { repositories, worksInFolder } = client.chat(chatId).chat;
  expect(worksInFolder).toBe(false);
  expect(repositories.map(({ repositoryId, worktree }) => [repositoryId, worktree?.isReady])).toEqual([[web, true], [api, true]]);
  expect(result(client, chatId)).toMatchObject({ state: 'open', repositories: [{ repositoryId: web, tests: null }, { repositoryId: api, tests: { state: 'failed' } }] });
  await client.ask('acceptResult', naming(result(client, chatId)));
  expect(result(client, chatId).repositories.every(({ accepted }) => accepted?.branch === 'main')).toBe(true);
  expect(client.status(chatId)).toBe('Accepted');
});

test('a repository that stays as it was does not show, and one that is only read never does', async () => {
  const client = await online();
  const { web, projectId } = await two(client, 'read');
  const { chatId } = await client.ask('startChat', { projectId, ...agent, text: 'Change both' });
  await until(client, chatId, 'Ready to accept');
  expect(result(client, chatId).repositories.map(({ repositoryId }) => repositoryId)).toEqual([web]);
});

test('an Accept that stopped halfway says so, waits for the user, and finishes the rest', async () => {
  const client = await online();
  const { projectId } = await two(client);
  const { chatId } = await client.ask('startChat', { projectId, ...agent, text: 'Change both, and stop halfway' });
  await until(client, chatId, 'Ready to accept');
  await client.ask('acceptResult', naming(result(client, chatId)));
  expect(client.status(chatId)).toBe('Accepted in part');
  expect(needsYou(client.state)).toHaveLength(1);
  const { repositories, problem } = result(client, chatId);
  expect(repositories.map(({ accepted }) => accepted !== null)).toEqual([true, false]);
  expect(problem).toMatchObject({ code: 'cannot-accept' });
  const id = naming(result(client, chatId));
  expect((await client.request('throwAwayResult', id)).ok).toBe(false);
  await client.ask('acceptResult', id);
  expect(client.status(chatId)).toBe('Accepted');
  expect(result(client, chatId).problem).toBeNull();
});

test('the agent gets each repository with its own settings, rules and access, and nothing of another', async () => {
  const given: TurnInput[] = [];
  stop();
  await start(0, agentThat((input) => Promise.resolve(void given.push(input))));
  const client = await online();
  const path = make('strict');
  mkdirSync(join(path, '.claude'));
  writeFileSync(join(path, '.claude/settings.json'), '{"language":"nl"}');
  const strict = await open(client, path);
  await client.ask('updateRepository', { repositoryId: strict, sandbox: true });
  const { web, projectId } = await two(client);
  await client.ask('startChat', { projectId, ...agent, text: 'Go', repositories: [{ repositoryId: web, access: 'change' }, { repositoryId: strict, access: 'read' }] });
  await eventually(() => expect(given).toHaveLength(1));
  expect(given[0]!.notes).toBe('The site calls the API.');
  expect(given[0]!.repositories).toMatchObject([
    { name: 'web', access: 'change', sandbox: false, settings: [], hasCheckpoint: true },
    { name: 'strict', access: 'read', sandbox: true, settings: ['{"language":"nl"}'], allowRules: [] },
  ]);
});

test('no chat starts while one of its repositories is not trusted, and trust in one is not trust in another', async () => {
  const client = await online();
  const { web, projectId } = await two(client);
  const other = await open(client, make('other'), false);
  const chat = { projectId, ...agent, text: 'Go', repositories: [web, other].map((repositoryId) => ({ repositoryId, access: 'change' as const })) };
  expect(await client.request('startChat', chat)).toMatchObject({ problem: { code: 'not-trusted' } });
  expect(client.state.chats.size).toBe(0);
});

test('what cannot stand together is refused with the name', async () => {
  const client = await online();
  const { web, api, projectId } = await two(client);
  const empty = await open(client, make('empty', { commit: false }));
  const plain = join(realpathSync.native(folder), 'plain');
  mkdirSync(plain);
  const noGit = await open(client, plain);
  const inner = await open(client, make('web/inner'));
  const change = (...ids: string[]) => client.request('updateProject', { projectId, repositories: ids.map((repositoryId) => ({ repositoryId, access: 'change' })) });
  for (const [ids, words] of [[[web, empty], 'empty'], [[web, noGit], 'plain'], [[web, inner], 'inside'], [[web, web], 'twice'], [[web, 'no-such'], 'does not know']] as const) {
    expect(await change(...ids), words).toMatchObject({ problem: { message: expect.stringContaining(words) as unknown } });
  }
  expect((await change(noGit)).ok).toBe(true); // Alone it can.
  expect((await change(web, api)).ok).toBe(true);
});

test('a chat can add a repository and change its access, and cannot lose one', async () => {
  const client = await online();
  const { web, api, projectId } = await two(client);
  const only = [{ repositoryId: web, access: 'change' as const }];
  const { chatId } = await client.ask('startChat', { projectId, ...agent, text: 'A job', repositories: only });
  await until(client, chatId, 'Ready to accept');
  await client.ask('updateChat', { chatId, repositories: [...only, { repositoryId: api, access: 'read' }] });
  expect(client.chat(chatId).chat.repositories).toMatchObject([{ worktree: { isReady: true } }, { repositoryId: api, access: 'read', worktree: null }]);
  expect(await client.request('updateChat', { chatId, repositories: only })).toMatchObject({ problem: { message: expect.stringContaining('api') as unknown } });
  await client.ask('sendMessage', { chatId, text: 'More' });
  await eventually(() => expect(client.chat(chatId).chat.repositories[1]!.worktree?.isReady).toBe(true));
  // The project itself stays as it was.
  expect(repositoriesOf(client.state, client.state.projects[0]!).map(({ name }) => name)).toEqual(['web', 'api']);

  // A chat that works in the folder itself stays alone.
  const { chatId: plain } = await client.ask('startChat', { projectId, ...agent, text: 'Hello', repositories: only });
  await until(client, plain, 'Done');
  expect((await client.request('updateChat', { chatId: plain, repositories: [...only, { repositoryId: api, access: 'read' }] })).ok).toBe(false);
});

test('the agent asks for a repository, and one yes trusts it, gives access and can keep it for the project', async () => {
  const client = await online();
  const web = await open(client, make('web'));
  make('greenhouse-api');
  const { projectId } = await client.ask('addProject', { folder: join(folder, 'web') });
  const { chatId } = await client.ask('startChat', { projectId, ...agent, text: 'A job in another repository' });
  await until(client, chatId, 'Asks for a repository');
  const item = asked(client, chatId);
  const { id, brings } = client.state.repositories.find(({ name }) => name === 'greenhouse-api')!;
  expect(item).toMatchObject({ repositoryId: id, access: 'change', state: 'open' });
  expect(needsYou(client.state)).toHaveLength(1);
  const answer = (trusts: typeof brings | null) => client.request('answerRepository', { ...naming(item), answer: { access: 'read', forProject: true, trusts } });
  expect(await answer(null)).toMatchObject({ problem: { code: 'not-trusted' } });
  expect(await answer([{ kind: 'git-hook', name: 'x', version: 'y' }])).toMatchObject({ problem: { code: 'folder-changed' } });
  expect(client.status(chatId)).toBe('Asks for a repository');
  expect((await answer(brings)).ok).toBe(true);
  await until(client, chatId, 'Ready to accept');
  expect(client.texts(chatId).join('\n')).toContain('I can work in greenhouse-api now, and only read there.');
  expect(asked(client, chatId)).toMatchObject({ state: 'answered', answer: { access: 'read', forProject: true } });
  const list = [{ repositoryId: web, access: 'change' }, { repositoryId: id, access: 'read' }];
  expect(client.state.projects[0]!.repositories).toEqual(list);
  expect(client.chat(chatId).chat.repositories).toMatchObject(list);
});

test('a yes for the project also changes the access that the project had for it', async () => {
  const client = await online();
  const web = await open(client, make('web'));
  const api = await open(client, make('greenhouse-api'));
  const { projectId } = await client.ask('addProject', { folder: join(folder, 'web') });
  const { chatId } = await client.ask('startChat', { projectId, ...agent, text: 'A job in another repository' });
  await until(client, chatId, 'Asks for a repository');
  // Meanwhile the user adds it in the settings, only to read.
  await client.ask('updateProject', { projectId, repositories: [{ repositoryId: web, access: 'change' }, { repositoryId: api, access: 'read' }] });
  await client.ask('answerRepository', { ...naming(asked(client, chatId)), answer: { access: 'change', forProject: true, trusts: null } });
  expect(client.state.projects[0]!.repositories).toEqual([{ repositoryId: web, access: 'change' }, { repositoryId: api, access: 'change' }]);
  await until(client, chatId, 'Ready to accept');
});

test('a no, and a stop during the question, leave everything as it was', async () => {
  const client = await online();
  await open(client, make('web'));
  make('greenhouse-api');
  const { projectId } = await client.ask('addProject', { folder: join(folder, 'web') });
  const ask = async () => {
    const { chatId } = await client.ask('startChat', { projectId, ...agent, text: 'A job in another repository' });
    await until(client, chatId, 'Asks for a repository');
    return chatId;
  };
  const refused = await ask();
  await client.ask('answerRepository', { ...naming(asked(client, refused)), answer: null });
  await until(client, refused, 'Ready to accept');
  const stopped = await ask();
  await client.ask('stopTurn', { chatId: stopped });
  await until(client, stopped, 'Stopped');
  expect(asked(client, stopped).state).toBe('expired');
  for (const chatId of [refused, stopped]) expect(client.chat(chatId).chat.repositories).toHaveLength(1);
  expect(client.state.repositories.find(({ name }) => name === 'greenhouse-api')!.trustedAt).toBeNull();
});

// ---- What older versions stored. The fixtures were made by running those versions. ----

for (const version of ['ab0115c', '63f1e2a']) {
  test(`data of ${version} becomes projects with one repository, and nothing is lost`, () => {
    const data = mkdtempSync(join(tmpdir(), 'puffin-old-'));
    const fixture = join(import.meta.dirname, `fixtures/${version}.db`);
    const look = () => {
      const store = new Store(data);
      const { projects, repositories, chats } = store.snapshot();
      const [project, repository] = [projects[0]!, repositories[0]!];
      expect([projects.length, repositories.length]).toEqual([1, 1]);
      expect(project.repositories).toEqual([{ repositoryId: repository.id, access: 'change' }]);
      expect(repository).toMatchObject({ trustedAt: expect.any(Number) as unknown, addresses: [{ address: 'registry.npmjs.org' }], sandbox: version === '63f1e2a' });
      expect(repository.allowed).toHaveLength(version === '63f1e2a' ? 1 : 0);
      expect(store.trust(repository.id)).toBeTruthy();
      const removed = store.repositories().length && chats.length;
      expect(removed).toBe(version === '63f1e2a' ? 4 : 3);
      for (const chat of chats) expect(chat).toMatchObject({ worksInFolder: true, repositories: [{ repositoryId: repository.id, access: 'change', worktree: null }] });
      const done = chats.find(({ title }) => title === 'Fix the date')!;
      const turns = store.turns(done.id);
      expect(turns).toHaveLength(2);
      expect(turns[0]).toMatchObject({ checkpointId: 'cp1', checkpointGaps: [{ repositoryId: repository.id, what: 'submodules' }] });
      const results = store.items(done.id).filter((item) => item.kind === 'result');
      expect(results).toHaveLength(2);
      expect(results[0]).toMatchObject({ state: 'shown', repositories: [{ repositoryId: repository.id, files: [{ path: 'src/frost/warning.ts' }, {}] }] });
      expect(store.items(done.id).filter((item) => item.kind === 'text').length).toBeGreaterThan(3);
      expect(chats.find(({ title }) => title === 'question')!.waiting).toMatchObject([{ text: 'This waits' }]);
      store.close();
      return JSON.stringify({ projects, repositories, chats, turns, results });
    };
    copyFileSync(fixture, join(data, 'puffin.db'));
    const migrated = look();
    expect(look()).toBe(migrated); // A second start changes nothing.
    // The same from a file that is rescued instead of migrated.
    copyFileSync(fixture, join(data, 'puffin.db'));
    rescue(data);
    expect(look()).toBe(migrated);
    rmSync(data, { recursive: true });
  });
}

/** Every record as it is stored, without a store that changes it. */
function rawRecords(path: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  const list = (query: string) => db.prepare(query).all().map((row) => ({ ...row }));
  const bodies = (table: string) => list(`select body from ${table} order by id`).map(({ body }) => JSON.parse(String(body)) as Record<string, unknown>);
  const found = {
    version: Number(db.prepare('pragma user_version').get()!.user_version),
    ...Object.fromEntries(['project', 'chat', 'turn', 'item'].map((table) => [table, bodies(table)])) as Record<'project' | 'chat' | 'turn' | 'item', Record<string, unknown>[]>,
    checkpoints: list('select id, chatId, repository, body from checkpoint order by id'),
    sessions: list('select chatId, id from session order by chatId'),
    received: list(`select name from sqlite_master where name = 'received'`).length ? list('select id, chatId from received order by id') : [],
  };
  db.close();
  return found;
}

test('data of the version that people use now keeps every record, and a copy from before stays beside it', () => {
  const data = mkdtempSync(join(tmpdir(), 'puffin-old-'));
  const fixture = join(import.meta.dirname, 'fixtures/afc4978.db');
  const path = join(data, 'puffin.db');
  copyFileSync(fixture, path);
  const old = rawRecords(fixture);
  expect([old.chat.length, old.turn.length, old.checkpoints.length]).toEqual([6, 7, 7]);
  new Store(data).close();
  const now = rawRecords(path);
  expect(now.version).toBeGreaterThan(old.version);
  for (const table of ['chat', 'turn', 'item'] as const) {
    expect(now[table]).toHaveLength(old[table].length);
    for (const [index, record] of old[table].entries()) {
      // Only a result is told in another way: per repository.
      const { files, ...same } = record;
      expect(now[table][index]).toMatchObject(files ? { ...same, state: 'shown', repositories: [{ files: (files as object[]).map((file) => ({ ...file })) }] } : record);
    }
  }
  const { addresses, allowed, sandbox, trustedAt, folder: place } = old.project[0]!;
  const store = new Store(data);
  expect(store.repositories()).toMatchObject([{ folder: place, addresses, allowed, sandbox, trustedAt }]);
  expect(store.snapshot().chats.every((chat) => chat.worksInFolder)).toBe(true);
  store.close();
  expect([now.checkpoints, now.sessions, now.received]).toEqual([old.checkpoints, old.sessions, old.received]);

  // The older app starts with this file when it gets the old name again.
  const copies = readdirSync(data).filter((name) => name.startsWith('puffin-before-'));
  expect(copies).toEqual([expect.stringMatching(/^puffin-before-v\d+-[\d-]+\.db$/)]);
  expect(rawRecords(join(data, copies[0]!))).toEqual(old);
  expect(statSync(join(data, copies[0]!)).mode & 0o077).toBe(0);
  // It holds chats that the user may have deleted since, so it does not stay for ever.
  utimesSync(join(data, copies[0]!), 0, 0);
  new Store(data).close();
  expect(readdirSync(data).filter((name) => name.startsWith('puffin-before-'))).toEqual([]);
  rmSync(data, { recursive: true });
});

test('nothing changes in the data when the copy from before cannot be made', () => {
  const data = mkdtempSync(join(tmpdir(), 'puffin-old-'));
  const path = join(data, 'puffin.db');
  copyFileSync(join(import.meta.dirname, 'fixtures/afc4978.db'), path);
  const old = rawRecords(path);
  // eslint-disable-next-line @typescript-eslint/unbound-method -- called with its own "this" below
  const prepare = DatabaseSync.prototype.prepare;
  vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (this: DatabaseSync, query: string) {
    if (query.startsWith('vacuum')) throw Object.assign(new Error('full'), { code: 'ERR_SQLITE_ERROR', errcode: 13 });
    return prepare.call(this, query);
  });
  expect(() => new Store(data)).toThrow('The disk is full.');
  vi.restoreAllMocks();
  expect(rawRecords(path)).toEqual(old);
  rmSync(data, { recursive: true });
});

test('a folder that is opened twice is one repository', async () => {
  const client = await online();
  const path = make('web');
  const first = await open(client, path);
  const { projectId } = await client.ask('addProject', { folder: path });
  expect(firstOf(client, projectId).id).toBe(first);
  expect(await open(client, `${path}/`)).toBe(first);
});
