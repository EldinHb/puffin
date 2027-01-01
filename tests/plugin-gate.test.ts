import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { Gate, openToOthers, patternOf } from '../src/engine/plugin-gate.ts';
import { core } from '../src/plugin-api/index.ts';
import { filesPlugin } from '../src/plugins/files/engine.ts';
import { gitPlugin } from '../src/plugins/git/engine.ts';
import { searchPlugin } from '../src/plugins/search/engine.ts';
import { fakePlugins } from '../src/plugins/fakes.ts';
import type { Store } from '../src/engine/store.ts';
import { Manifest, type From, type Place, type Right } from '../src/protocol/index.ts';
import { eventually, firstOf, online, openTrusted, stop, type TestClient } from './engine-client.ts';
import { begin, git, keptHome, project, read, startReal, write } from './worktree-client.ts';

// What a plugin from outside gets of the real files, git and search of a project, and what it does not.

const CORE = { manifest: Manifest.parse({ id: 'puffin', name: 'Puffin', description: '', version: '1', api: 1 }), contract: core };
/** Looks like one, and opens nothing. */
const KEY = `ghp_${'a1'.repeat(18)}`;
let client: TestClient;
let source: string;
let projectId: string;
let own: Place & { kind: 'own' };

beforeEach(async () => {
  stop();
  await startReal([filesPlugin, searchPlugin, gitPlugin]);
  client = await online();
  projectId = await openTrusted(client, project);
  own = { kind: 'own', repositoryId: firstOf(client, projectId).id };
  source = mkdtempSync(join(tmpdir(), 'puffin-gate-'));
});
afterEach(() => rmSync(source, { recursive: true, force: true }));

/** Installs it with these rights, and gives what its panel in this project can do. */
async function plugin(permissions: Right[], change: Partial<From> = {}, id = 'guest', more: object = {}) {
  writeFileSync(join(source, 'plugin.json'), JSON.stringify({ id, name: 'Guest', description: '', version: '1', api: 1, permissions, ...more }));
  await client.ask('installPlugin', { proposalId: (await client.ask('lookAtPlugin', { from: source })).proposal.id });
  const { hash } = client.state.plugins.find((one) => one.id === id)!.outside!;
  const from: From = { pluginId: id, hash, projectId, chatId: null, ...change };
  return {
    from,
    async call(name: string, params: unknown = {}) {
      const [pluginId, call] = name.split('.') as [string, string];
      const reply = await client.request('callPlugin', { pluginId, name: call, params, from });
      return reply.ok ? reply.value.value : `no: ${reply.problem.message}`;
    },
    watch: ((part, topic, params, watchId) => client.watch(part, topic, params, watchId, from)) as TestClient['watch'],
  };
}
/** The first value, which comes a moment after the answer. */
async function firstIn<T>(values: Promise<T[]>): Promise<T> {
  const all = await values;
  await eventually(() => expect(all.length).toBeGreaterThan(0));
  return all[0]!;
}
const inFull = { isPattern: false, matchCase: false, wholeWord: false, only: [] };
const refusal = (work: Promise<unknown>) => work.then(() => 'It worked.', (error: Error) => error.message);

test('a pattern is a path, with * in one name and ** for folders', () => {
  const matches = (pattern: string, path: string) => patternOf(pattern).test(path);
  for (const [pattern, path] of [['docs/*.md', 'docs/a.md'], ['docs/**', 'docs/a/b.md'], ['**/*.md', 'a.md'], ['**/*.md', 'a/b/c.md'], ['a/**/b', 'a/b'], ['a/**/b', 'a/x/y/b'], ['**', 'a/b'], ['a+(b).txt', 'a+(b).txt']]) expect(matches(pattern!, path!), `${pattern} ${path}`).toBe(true);
  for (const [pattern, path] of [['docs/*.md', 'docs/a/b.md'], ['docs/*.md', 'docs/a.md.txt'], ['docs/*.md', 'xdocs/a.md'], ['docs/**', 'docs'], ['a.b', 'axb'], ['a/**/b', 'ab'], ['*.md', 'a/b.md'], ['docs/*.md', 'docs/a.md\nx']]) expect(matches(pattern!, path!), `${pattern} ${path}`).toBe(false);
});

test('every call with a right is open on purpose or not at all', () => {
  const named = fakePlugins().flatMap(({ manifest, contract }) => Object.entries({ ...contract.calls, ...contract.topics }).flatMap(([name, { permission }]) => (permission === null ? [] : [`${manifest.id}.${name}`])));
  // All pulls and find are about the repositories of all projects, ended pulls about those of one chat, and watches about several at once.
  expect(named.filter((one) => !openToOthers().includes(one)).sort()).toEqual(['git.allPulls', 'git.endedPulls', 'git.find', 'git.watches']);
  expect(openToOthers().filter((one) => !named.includes(one))).toEqual([]);
});

test('it reads the files that it named, and nothing else by any way', async () => {
  write('docs/a.md', 'rose in a\n');
  write('docs/deep/b.md', 'rose in b\n');
  write('docs/.env.md', 'rose in a key\n');
  write('.env', 'KEY=rose\n');
  write('src/x.ts', 'rose in x\n');
  symlinkSync('../.env', join(project, 'docs/link.md'));
  symlinkSync('../src', join(project, 'docs/away'));
  const guest = await plugin([{ right: 'files:read', paths: ['docs/**'] }]);
  const file = async (path: string, place: Place = own) => (await firstIn(guest.watch(filesPlugin, 'file', { place, path })))?.text;
  expect(await file('docs/a.md')).toBe('rose in a\n');
  expect(await file('docs/deep/b.md')).toBe('rose in b\n');
  for (const path of ['.env', 'src/x.ts', 'a.txt', 'docs/.env.md', 'docs/link.md', 'docs/away/x.ts', 'docs/../.env', 'DOCS/../.env', '/etc/hosts', '.git/config']) expect(await refusal(file(path)), path).not.toBe('It worked.');

  expect(await guest.call('files.find', { place: own, text: '' })).toEqual({ paths: expect.not.arrayContaining(['a.txt', '.env', 'docs/.env.md', 'src/x.ts']) as string[] });
  expect(((await guest.call('files.find', { place: own, text: 'a' })) as { paths: string[] }).paths).toContain('docs/a.md');
  const names = async (path: string) => (await firstIn(guest.watch(filesPlugin, 'folder', { place: own, path }))).entries.map(({ name }) => name).sort();
  expect(await names('')).toEqual(['docs']);
  expect(await names('docs')).toEqual(['a.md', 'away', 'deep', 'link.md']);
  expect(await refusal(names('src'))).toContain('may not look in src');
  expect(await refusal(names('docs/away'))).toContain('may not look in');
  const found = await guest.watch(searchPlugin, 'results', { places: [own], text: 'rose', ...inFull });
  await eventually(() => expect(found.at(-1)?.type).toBe('done'));
  expect(found.flatMap((one) => (one.type === 'found' ? one.found.map(({ path }) => path) : [])).sort()).toEqual(['docs/a.md', 'docs/deep/b.md']);

  // Changing asks another right, and git too.
  expect(await guest.call('files.write', { place: own, path: 'docs/a.md', text: 'x', version: null })).toContain('did not ask for the right “files:write”');
  expect(await guest.call('git.branches', { repositoryId: own.repositoryId })).toContain('“git:read”');
  expect(read('docs/a.md')).toBe('rose in a\n');
});

test('a file that turns into a link to another one while it is followed is not sent, and following ends', async () => {
  write('docs/a.md', 'rose\n');
  write('.env', 'KEY=rose\n');
  const guest = await plugin([{ right: 'files:read', paths: ['docs/a.md'] }]);
  const values = await guest.watch(filesPlugin, 'file', { place: own, path: 'docs/a.md' }, 'w');
  await eventually(() => expect(values).toHaveLength(1));
  rmSync(join(project, 'docs/a.md'));
  symlinkSync('../.env', join(project, 'docs/a.md'));
  await eventually(() => expect(client.ended.get('w')).toContain('may not read .env'));
  expect(JSON.stringify(values)).not.toContain('KEY');
});

test('it changes only what it named, never what starts something, and what it replaced stays', async () => {
  write('docs/a.md', 'of the user\n');
  write('docs/.github/workflows/x.yml', 'on: push\n');
  const guest = await plugin([{ right: 'files:read', paths: ['docs/a.md'] }, { right: 'files:write', paths: ['docs/**', '.husky/pre-commit'] }]);
  const version = (await client.watch(filesPlugin, 'file', { place: own, path: 'docs/a.md' })).at(-1)!.version;
  const first = (await guest.call('files.write', { place: own, path: 'docs/a.md', text: 'one\n', version })) as { version: string };
  await guest.call('files.write', { place: own, path: 'docs/a.md', text: 'two\n', version: first.version });
  expect(read('docs/a.md')).toBe('two\n');
  // Once, and not each step of the plugin.
  const kept = readdirSync(keptHome, { recursive: true, encoding: 'utf8' }).filter((one) => one.endsWith('/was') || one === 'was').map((one) => readFileSync(join(keptHome, one), 'utf8'));
  expect(kept).toEqual(['of the user\n']);
  expect(await guest.call('files.write', { place: own, path: 'docs/new.md', text: 'new\n', version: null })).toMatchObject({ version: expect.any(String) as string });
  for (const path of ['a.txt', 'docs/.github/workflows/x.yml', '.husky/pre-commit', 'docs/.env', 'docs/.git/config', '.git/hooks/pre-commit', 'docs/CLAUDE.md']) expect(await guest.call('files.write', { place: own, path, text: 'x', version: null }), path).toMatch(/^no: /);
  expect(await guest.call('files.move', { place: own, path: 'docs/new.md', to: 'a2.txt' })).toContain('may not change a2.txt');
  expect(await guest.call('files.move', { place: own, path: 'a.txt', to: 'docs/a.txt' })).toContain('may not change a.txt');
  expect(await guest.call('files.remove', { place: own, path: 'a.txt' })).toMatch(/^no: /);
  expect(await guest.call('files.bringBack', { undo: 'x' })).toContain('No plugin can use');
  expect(existsSync(join(project, 'a.txt')) && !existsSync(join(project, '.husky'))).toBe(true);

  // Not in a repository that this project only reads.
  await client.ask('updateProject', { projectId, repositories: [{ repositoryId: own.repositoryId, access: 'read' }] });
  expect(await guest.call('files.write', { place: own, path: 'docs/more.md', text: 'x', version: null })).toContain('Nothing may change');
});

test('it only gets the project in which it is open, and only as the version that was agreed to', async () => {
  const other = join(source, 'other');
  mkdirSync(other);
  writeFileSync(join(other, 'a.txt'), 'theirs');
  const otherProject = await openTrusted(client, other);
  const theirs: Place = { kind: 'own', repositoryId: firstOf(client, otherProject).id };
  const guest = await plugin([{ right: 'files:read', paths: ['**'] }, 'git:read']);
  expect(await guest.call('files.find', { place: own, text: 'a' })).toMatchObject({ paths: expect.arrayContaining(['a.txt']) as string[] });
  expect(await guest.call('files.find', { place: theirs, text: 'a' })).toContain('is not open in the project');
  expect(await refusal(guest.watch(searchPlugin, 'results', { places: [own, theirs], text: 'a', ...inFull }))).toContain('is not open in the project');
  expect(await (await plugin([{ right: 'files:read', paths: ['**'] }], { projectId: null }, 'nowhere')).call('files.find', { place: own, text: 'a' })).toContain('is not open in the project');
  for (const change of [{ hash: 'f'.repeat(64) }, { pluginId: 'files' }]) expect(await client.request('callPlugin', { pluginId: 'files', name: 'find', params: { place: own, text: 'a' }, from: { ...guest.from, ...change } })).toMatchObject({ ok: false, problem: { code: 'plugin-off' } });
  expect(await guest.call('nowhere.x')).toContain('There is no “nowhere.x”');
  for (const name of ['git.push', 'git.commit', 'git.discard', 'git.switchTo', 'git.openPulls']) expect(await guest.call(name, {}), name).toMatch(/^no: /);

  // What it follows ends when it is turned off, and nothing works any more.
  const states = await guest.watch(gitPlugin, 'state', { repositoryId: own.repositoryId });
  await eventually(() => expect(states.length).toBeGreaterThan(0));
  await client.ask('setPlugin', { pluginId: 'guest', isOn: false });
  const before = states.length;
  write('a.txt', 'changed\n');
  const mine = await client.watch(gitPlugin, 'state', { repositoryId: own.repositoryId });
  await eventually(() => expect(mine.at(-1)!.files.length).toBeGreaterThan(0));
  expect(states).toHaveLength(before);
  expect(await guest.call('files.find', { place: own, text: 'a' })).toContain('is turned off');
});

test('git shows no file for keys, and GitHub only by a number', async () => {
  write('.env', 'KEY=rose\n');
  git('add', '-f', '.env');
  const guest = await plugin(['git:read', 'git:write', 'github:read']);
  expect(await guest.call('git.diff', { repositoryId: own.repositoryId, path: '.env', part: 'commit' })).toContain('.env often holds keys');
  expect(await guest.call('git.stage', { repositoryId: own.repositoryId, paths: ['.env'], isStaged: false })).toContain('.env often holds keys');
  expect(await guest.call('git.read', { repositoryId: own.repositoryId, link: 'https://github.com/someone/private/issues/1' })).toContain('by its number');
  expect(await guest.call('git.read', { repositoryId: null, link: '1' })).toContain('in which repository');
  write('a.txt', 'changed\n');
  expect(JSON.stringify(await guest.call('git.diff', { repositoryId: own.repositoryId, path: 'a.txt', part: 'rest' }))).toContain('changed');
});

test('the gate itself lets nobody change the copy of a chat', async () => {
  write('a.txt', 'one\n');
  const repositories = [{ repositoryId: 'r', access: 'change' }];
  const store = { project: () => ({ id: 'p', repositories }), chat: () => ({ id: 'c', projectId: 'p' }) } as unknown as Store;
  const manifest = Manifest.parse({ ...CORE.manifest, permissions: [{ right: 'files:write', paths: ['a.txt'] }] });
  const gate = new Gate(store, () => Promise.resolve({ folder: project } as never), manifest, { pluginId: 'guest', hash: 'x', projectId: 'p', chatId: 'c' });
  const change = (place: object) => refusal(gate.open('files', 'write', filesPlugin.contract.calls.write, { place, path: 'a.txt', text: '', version: null }));
  expect(await change({ kind: 'own', repositoryId: 'r' })).toBe('It worked.');
  expect(await change({ kind: 'copy', repositoryId: 'r', chatId: 'c' })).toBe('These are the files of a chat. Only its agent changes them.');
});

test('it keeps things of its own, sees the chats of its project with a right, and sends five notifications in an hour', async () => {
  const begun = await begin(`write a.txt=${KEY}`);
  client = begun.client;
  const mine = client.chat(begun.chatId).chat;
  projectId = mine.projectId;
  const guest = await plugin(['chats:status', 'notify'], { chatId: mine.id });
  expect(await guest.call('puffin.about')).toMatchObject({ project: { id: projectId }, chatId: mine.id, places: [{ place: { kind: 'own' }, mayChange: true }, { place: { kind: 'copy', chatId: mine.id }, mayChange: false }] });
  await guest.call('puffin.keep', { key: 'size', value: { a: [1] } });
  expect(await guest.call('puffin.kept', { key: 'size' })).toEqual({ value: { a: [1] } });
  expect(await guest.call('puffin.keep', { key: 'more', value: 'x'.repeat(4_999_990) })).toContain('5 MB at most');
  expect(await (await plugin([], {}, 'other')).call('puffin.kept', { key: 'size' })).toEqual({ value: null });
  await guest.call('puffin.keep', { key: 'size', value: null });
  expect(await guest.call('puffin.kept', { key: 'size' })).toEqual({ value: null });

  const chats = await guest.watch(CORE, 'chats', {});
  expect(chats.at(-1)!.chats).toMatchObject([{ id: mine.id, state: 'done' }]);
  await client.ask('updateChat', { chatId: mine.id, title: 'Roses' });
  await eventually(() => expect(chats.at(-1)!.chats[0]!.title).toBe('Roses'));
  expect(await guest.call('puffin.messages', { chatId: mine.id })).toContain('“chats:read”');
  expect(await guest.call('puffin.draft', { chatId: null, text: 'x' })).toContain('“chats:draft”');
  for (let count = 0; count < 5; count++) expect(await guest.call('puffin.notify', { text: 'Ready' })).toEqual({});
  expect(await guest.call('puffin.notify', { text: 'Ready' })).toContain('5 notifications in the last hour');

  const reader = await plugin(['chats:read', 'chats:draft'], {}, 'reader');
  const said = JSON.stringify(await reader.call('puffin.messages', { chatId: mine.id }));
  expect(said).toContain('write a.txt');
  expect(said).not.toContain(KEY);
  expect(await reader.call('puffin.messages', { chatId: 'x' })).toContain('is not open in the project of this chat');
  expect(await reader.call('puffin.draft', { chatId: mine.id, text: 'x' })).toEqual({});
});

test('what the user chose in Settings reaches the plugin, which can only read it', async () => {
  const settings = [{ id: 'unit', name: 'Unit', type: 'choice', default: 'kB', choices: [{ value: 'kB', name: 'Kilobytes' }, { value: 'MB', name: 'Megabytes' }] }, { id: 'most', name: 'At most', type: 'number', default: 3, max: 9 }];
  const guest = await plugin([], {}, 'guest', { settings });
  const values = await guest.watch(CORE, 'settings', {});
  await eventually(() => expect(values).toEqual([{ values: { unit: 'kB', most: 3 } }]));
  const choose = (field: string, value: string | number | null) => client.ask('setPluginField', { pluginId: 'guest', field, value });
  await choose('unit', 'MB');
  await eventually(() => expect(values.at(-1)).toEqual({ values: { unit: 'MB', most: 3 } }));
  const chosen = () => client.state.plugins.find(({ id }) => id === 'guest')!.outside!.settings;
  expect(chosen()).toEqual({ unit: 'MB' });
  for (const [field, value] of [['unit', 'GB'], ['most', 10], ['most', '3'], ['other', 1], ['__proto__', 1]] as const) expect([field, value, await refusal(choose(field, value))]).toEqual([field, value, expect.not.stringContaining('It worked')]);
  expect(await guest.call('puffin.keep', { key: '!settings', value: { most: 100 } })).toContain('cannot begin with');
  expect(await guest.call('puffin.kept', { key: '!settings' })).toContain('cannot begin with');

  // Another version has other fields, and what does not fit them does not count.
  const next = await plugin([], {}, 'guest', { version: '2', settings: [settings[1], { id: 'unit', name: 'Unit', type: 'switch', default: true }] });
  expect(chosen()).toEqual({});
  expect((await firstIn(next.watch(CORE, 'settings', {}, 'again'))).values).toEqual({ most: 3, unit: true });
  await choose('most', 7);
  await choose('most', null);
  expect(chosen()).toEqual({});
});
