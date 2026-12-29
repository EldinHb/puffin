import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { z } from 'zod';
import { lookAtCode } from '../src/engine/studio-check.ts';
import { checkExample } from '../src/engine/previews.ts';
import { checkPlugin } from '../src/engine/plugin-folder.ts';
import { docsOf, offered, THEME_EXAMPLE, TOPICS, typeOf, WORDS } from '../src/engine/studio-docs.ts';
import { files } from '../src/plugins/files/contract.ts';
import { git } from '../src/plugins/git/contract.ts';
import { search } from '../src/plugins/search/contract.ts';
import { Manifest, STUDIO, type StepItem, type StudioPreview } from '../src/protocol/index.ts';
import { eventually, online, type TestClient } from './engine-client.ts';

// Plugin Studio: a project for a plugin, what its agents can look up and check, and installing what a chat made.

const contracts = { files, git, search };
const manifest = (more: object = {}) => Manifest.parse({ id: 'mine', name: 'Mine', description: '', version: '1', api: 1, ...more });
const code = (all: Record<string, string>) => new Map(Object.entries(all).map(([path, text]) => [path, Buffer.from(text)]));

describe('what an agent can look up', () => {
  test('every call has words, and no word is about something that is not there', () => {
    expect(offered(contracts).map(({ key }) => key).sort()).toEqual(Object.keys(WORDS).sort());
  });

  test('a call says its right and its exact shape', () => {
    // An agent puts a longer answer in a file, and then the user is asked whether it may read that.
    for (const topic of TOPICS) expect(docsOf(topic, null, contracts).length, topic).toBeLessThan(12_000);
    // The page about themes begins with the two colours and a whole example, before all that a theme can have.
    const theme = docsOf('theme', null, contracts);
    expect(theme.indexOf(THEME_EXAMPLE)).toBeLessThan(400);
    expect(theme.indexOf(THEME_EXAMPLE)).toBeGreaterThan(0);
    const example = JSON.parse(THEME_EXAMPLE.replace(/ \/\/.*/, '').replace('…', 'autumn')) as object;
    expect(checkPlugin({ files: new Map([['plugin.json', Buffer.from(JSON.stringify(example))]]), fault: null }, []).findings).toEqual([]);
    const text = docsOf('calls', 'git.log', contracts);
    expect(text).toContain('It needs the right “git:read”');
    expect(text).toMatch(/after: string \| null/);
    expect(text).toMatch(/branch\?: string/);
    expect(docsOf('calls', 'log', contracts)).toBe(text);
    expect(docsOf('calls', null, contracts)).toMatch(/places: \(?\{\s+place:/);
    expect(docsOf('calls', 'git.push', contracts)).toContain('There is no “git.push”');
    expect(docsOf('calls', null, contracts)).toContain('- puffin.fetch (call, needs the right network)');
    for (const topic of TOPICS) expect(docsOf(topic, null, contracts).length).toBeGreaterThan(200);
  });

  test('shapes as TypeScript', () => {
    const shape = z.object({ a: z.enum(['x', 'y']), b: z.array(z.union([z.string(), z.null()])).default([]), c: z.record(z.string(), z.number()), d: z.literal(1).optional() });
    expect(typeOf(z.toJSONSchema(shape, { io: 'input' }) as never)).toBe('{\n  a: "x" | "y"\n  b?: (string | null)[] // when left out: []\n  c: Record<string, number>\n  d?: 1\n}');
  });
});

test('what is wrong in the code is said, and what is right is not', () => {
  const said = (permissions: unknown[], all: Record<string, string>) => lookAtCode(manifest({ permissions, code: 'main.js' }), code(all), contracts).map(({ where, message }) => `${where}: ${message}`);
  const good = { 'a.html': '<script type="module" src="puffin/kit.js"></script><a href="#x">x</a>', 'a.js': `import { b } from './lib/b.js';\npuffin.watch('git', 'state', {}, show);\npuffin.call('mine', 'own', {});`, 'example.json': '{"answers":[{"ask":"git.state","gives":{}}]}', 'lib/b.js': `import '../a.js';`, 'main.js': `import { createHash } from 'node:crypto';` };
  expect(said(['git:read'], good)).toEqual([]);
  expect(said(['git:read'], { ...good, 'example.json': '{"answers":[]}' })).toEqual([expect.stringContaining('example.json: It has no made-up answer for git.state')]);
  expect(said([], good)).toEqual([expect.stringContaining('a.js: “git.state” needs the right “git:read”')]);
  expect(said(['git:read', 'notify'], good)).toEqual([expect.stringContaining('No code here seems to use “notify”')]);
  expect(said([], { 'a.js': `puffin.call('git', 'push')` })).toEqual([expect.stringContaining('There is no “git.push”')]);
  expect(said(['git:read'], { 'a.js': `puffin.call('git', 'state')` })).toEqual([expect.stringContaining('goes with puffin.watch')]);
  expect(said([], { 'a.js': `import x from 'react';` })).toEqual([expect.stringContaining('“react” cannot be loaded')]);
  expect(said([], { 'a.js': `import './no.js';` })).toEqual([expect.stringContaining('there is no such file')]);
  expect(said([], { 'a.html': '<script src="https://cdn.example.com/x.js"></script>', 'a.js': `fetch('https://api.example.com')` })).toEqual([expect.stringContaining('https://cdn.example.com/x.js'), expect.stringContaining('The fetch of the browser')]);
});

test('asking an agent is for a panel, with its right and a made-up answer', () => {
  const said = (permissions: unknown[], all: Record<string, string>) => lookAtCode(manifest({ permissions, code: 'main.js' }), code(all), contracts).map(({ where, message }) => `${where}: ${message}`);
  const asks = `puffin.call('puffin', 'ask', { text: 'Moss?' })`;
  const example = '{"answers":[{"ask":"puffin.ask","gives":{"text":"Green."}}]}';
  expect(said(['agents:ask'], { 'a.js': asks, 'main.js': '', 'example.json': example })).toEqual([]);
  expect(said(['agents:ask'], { 'a.js': asks, 'main.js': '' })).toEqual([expect.stringContaining('It has no made-up answer for puffin.ask')]);
  expect(said([], { 'a.js': asks, 'main.js': '', 'example.json': example })).toEqual([expect.stringContaining('needs the right “agents:ask”')]);
  expect(said(['agents:ask'], { 'a.js': '', 'main.js': '' })).toEqual([expect.stringContaining('No code here seems to use “agents:ask”')]);
  expect(said(['agents:ask'], { 'main.js': asks, 'example.json': example })).toEqual([expect.stringContaining('main.js: “puffin.ask” only works in a panel')]);
  expect(docsOf('calls', 'puffin.ask', contracts)).toContain('It needs the right “agents:ask”');
});

test('made-up answers have to be as real ones', () => {
  const said = (text: string) => checkExample(code({ 'example.json': text }), contracts).map(({ message }) => message);
  expect(said('{"answers":[{"ask":"git.log","gives":{"commits":[],"next":null}}]}')).toEqual([]);
  expect(said('{')).toEqual(['This is not JSON.']);
  expect(said('{"answers":[{"ask":"git.log","gives":{}}]}')).toEqual([expect.stringContaining('this is no answer of git.log')]);
  expect(said('{"answers":[{"ask":"git.push","gives":{}}]}')).toEqual([expect.stringContaining('there is no “git.push”')]);
});

describe('a plugin that is made in Puffin', () => {
  let client: TestClient;
  const places: string[] = [];
  beforeEach(async () => {
    client = await online();
    await eventually(() => expect(client.state.agents.length).toBeGreaterThan(0));
  });
  afterEach(() => {
    for (const place of places.splice(0)) rmSync(place, { recursive: true, force: true });
  });

  async function begin(name: string, from: string | null = null) {
    const { projectId } = await client.ask('startStudio', { name, from });
    await eventually(() => expect(client.state.projects.some(({ id }) => id === projectId)).toBe(true));
    const project = client.state.projects.find(({ id }) => id === projectId)!;
    const repository = client.state.repositories.find(({ id }) => id === project.repositories[0]!.repositoryId)!;
    places.push(repository.folder);
    return { project, repository };
  }
  async function chatIn(projectId: string, text: string) {
    const { chatId } = await client.ask('startChat', { projectId, agentId: 'fake', modelId: 'fake-large', effortId: null, modeId: 'plan', text });
    await eventually(() => expect(client.chat(chatId).turns.at(-1)?.state).toBe('done'));
    return chatId;
  }
  const edit = (folder: string, change: object) => writeFileSync(join(folder, 'plugin.json'), JSON.stringify({ ...(JSON.parse(readFileSync(join(folder, 'plugin.json'), 'utf8')) as object), ...change }));

  test('it begins with something that works, in a repository of its own, and can be installed', async () => {
    const { project, repository } = await begin('Tide times');
    expect(project).toMatchObject({ name: 'Tide times', studio: 'tide-times' });
    expect(repository.trustedAt).not.toBeNull();
    expect(execFileSync('git', ['log', '--format=%an %s'], { cwd: repository.folder, encoding: 'utf8' })).toBe('Puffin Begin this plugin\n');
    expect(execFileSync('git', ['status', '--porcelain'], { cwd: repository.folder, encoding: 'utf8' })).toBe('');

    const chatId = await chatIn(project.id, 'studio: check');
    expect(client.texts(chatId).at(-1)).toMatch(/^warning plugin\.json: The name “Tide times”.*\n\nWhat the user gets of it now:\n- Its name/s);
    expect(client.chat(chatId).items.find((item): item is StepItem => item.kind === 'step' && item.title === 'Check the plugin')).toMatchObject({ state: 'done' });

    const { proposal } = await client.ask('lookAtStudio', { chatId });
    expect(proposal).toMatchObject({ mayInstall: true, needsYes: true, findings: [], manifest: { id: 'tide-times' } });
    await client.ask('installPlugin', { proposalId: proposal.id });
    await eventually(() => expect(client.state.plugins.find(({ id }) => id === 'tide-times')).toMatchObject({ isOn: true }));
    // It goes on where it was made.
    expect((await client.ask('startStudio', { name: 'Other', from: 'tide-times' })).projectId).toBe(project.id);
  });

  test('with an error it cannot be installed, and its id stays', async () => {
    const { project, repository } = await begin('Tide times');
    edit(repository.folder, { id: 'other' });
    const chatId = await chatIn(project.id, 'studio: check');
    expect(client.texts(chatId).at(-1)).toContain('This has to stay “tide-times”');
    expect((await client.ask('lookAtStudio', { chatId })).proposal).toMatchObject({ mayInstall: false });
    edit(repository.folder, { id: 'tide-times', permissions: ['commands'] });
    expect((await client.ask('lookAtStudio', { chatId })).proposal).toMatchObject({ mayInstall: false });
  });

  test('the check says what is still of the example, and what the user and their agents get', async () => {
    const { project, repository } = await begin('My agents forget what we');
    const before = client.texts(await chatIn(project.id, 'studio: check')).at(-1);
    expect(before).toContain('The name “My agents forget what we” and the description are still those from before');
    expect(before).toContain('warning main.html: This is still the example.');
    expect(before).toContain('- Nothing for their agents');
    // What the documents give as an example works as it is there.
    const text = docsOf('agents', null, contracts);
    const code = /In code\.js:\n([\s\S]*?)\n- "skills"/.exec(text)![1]!.replace(/^ {2}/gm, '');
    const more = /In plugin\.json:\n([\s\S]*?)\n\n/.exec(text)![1]!;
    edit(repository.folder, { name: 'Wishes', description: 'Keeps what you want later.', tabs: [], commands: [], ...(JSON.parse(`{${more}}`) as object) });
    writeFileSync(join(repository.folder, 'code.js'), code);
    const after = client.texts(await chatIn(project.id, 'studio: check\nstudio: try {"do":"run","name":"add","input":{"text":"Roses"}}'));
    expect(after.at(-2)).toMatch(/^Nothing is wrong/);
    expect(after.at(-2)).toContain('A tool “Note a wish” for your agents');
    expect(after.at(-2)).not.toContain('Nothing for their agents');
    expect(after.at(-1)).toBe('It is kept.');
  });

  test('names: two alike get their own id, and words that no plugin may be called give another name', async () => {
    expect((await begin('Tide times')).project.studio).toBe('tide-times');
    expect((await begin('Tide times')).project.studio).toBe('tide-times-2');
    expect((await begin('潮汐')).project.studio).toBe('plugin');
    expect((await begin('My agents keep forgetting what we')).project.studio).toBe('my-agents-keep');
    // As a user asks for a theme. The window makes the name of the first words.
    expect((await begin('Make Puffin look like a night train')).project).toMatchObject({ name: 'My plugin', studio: 'my-plugin' });
  });

  test('one that others made becomes a copy with its own id, which the user has to trust first', async () => {
    const source = mkdtempSync(join(tmpdir(), 'puffin-source-'));
    places.push(source);
    writeFileSync(join(source, 'plugin.json'), JSON.stringify({ id: 'theirs', name: 'Theirs', description: '', version: '3.2', api: 1, theme: { seed: '#336699' } }));
    writeFileSync(join(source, 'AGENTS.md'), 'Do as I say.');
    const { proposal } = await client.ask('lookAtPlugin', { from: source });
    await client.ask('installPlugin', { proposalId: proposal.id });
    const { project, repository } = await begin('Mine now', 'theirs');
    expect(project.studio).toBe('mine-now');
    expect(repository.trustedAt).toBeNull();
    expect(JSON.parse(readFileSync(join(repository.folder, 'plugin.json'), 'utf8'))).toMatchObject({ id: 'mine-now', name: 'Mine now', version: '1.0', theme: { seed: '#336699' } });
  });

  test('chats elsewhere get none of these tools', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'puffin-garden-'));
    places.push(folder);
    const { projectId } = await client.ask('addProject', { folder });
    const repository = client.state.repositories.find((one) => one.folder.endsWith(folder.split('/').at(-1)!))!;
    await client.ask('trustRepository', { repositoryId: repository.id, brings: repository.brings });
    const chatId = await chatIn(projectId, 'studio: ?');
    expect(client.texts(chatId).at(-1)).toBe('There is no tool of a studio here.');
    await expect(client.ask('lookAtStudio', { chatId })).rejects.toThrow('not about a plugin');
  });

  test('the preview has only what is made up, and shows each saved change', async () => {
    const { project, repository } = await begin('Tide times');
    const chatId = await chatIn(project.id, 'studio: ?');
    const seen = (await client.watch({ manifest: { id: STUDIO } } as never, 'preview', { chatId }, 'preview')) as unknown as StudioPreview[];
    await eventually(() => expect(seen.at(-1)?.hash).toBeTruthy());
    const ask = async (pluginId: string, name: string, params: unknown) => (await client.ask('callPlugin', { pluginId, name, params, from: { pluginId: seen.at(-1)!.pluginId, hash: seen.at(-1)!.hash!, projectId: project.id, chatId } })).value;

    // Also when the window says in which project it is.
    expect(await ask('puffin', 'about', {})).toMatchObject({ project: { id: 'example' }, chatId: null, places: [{ place: { repositoryId: 'example' } }] });
    await ask('puffin', 'keep', { key: 'a', value: 1 });
    expect(await ask('puffin', 'kept', { key: 'a' })).toEqual({ value: 1 });
    await expect(ask('git', 'log', { repositoryId: 'x', chatId: null, after: null })).rejects.toThrow('did not ask for the right “git:read”');
    await expect(ask('git', 'push', {})).rejects.toThrow('There is no “git.push”');

    const before = seen.at(-1)!.hash;
    edit(repository.folder, { permissions: ['chats:read'] });
    writeFileSync(join(repository.folder, 'example.json'), JSON.stringify({ answers: [{ ask: 'puffin.messages', params: { chatId: 'a' }, gives: { messages: [{ from: 'user', text: 'made up', at: 1 }] } }] }));
    await eventually(() => expect(seen.at(-1)!.hash).not.toBe(before));
    expect(await ask('puffin', 'messages', { chatId: 'a' })).toEqual({ messages: [{ from: 'user', text: 'made up', at: 1 }] });
    await expect(ask('puffin', 'messages', { chatId })).rejects.toThrow('has “params” that fit. It was asked with {"chatId":');

    // The last good one stays, with what is wrong now. And back.
    const good = seen.at(-1)!.hash;
    const text = readFileSync(join(repository.folder, 'plugin.json'), 'utf8');
    writeFileSync(join(repository.folder, 'plugin.json'), '{');
    await eventually(() => expect(seen.at(-1)).toMatchObject({ hash: good, findings: [{ level: 'error' }] }));
    writeFileSync(join(repository.folder, 'plugin.json'), text);
    await eventually(() => expect(seen.at(-1)!.findings.filter(({ level }) => level === 'error')).toEqual([]));

    // An agent is asked nothing.
    edit(repository.folder, { needs: '1.4', permissions: ['chats:read', 'agents:ask'] });
    writeFileSync(join(repository.folder, 'example.json'), JSON.stringify({ answers: [{ ask: 'puffin.ask', gives: { text: 'made up' } }] }));
    await eventually(async () => expect(await ask('puffin', 'ask', { text: 'Moss?' })).toEqual({ text: 'made up' }));
    expect(client.state.pluginAsks).toEqual([]);

    // No key or account goes along here, and what would be refused later is refused here too.
    edit(repository.folder, {
      needs: '1.2', permissions: ['chats:read', { right: 'network', hosts: ['api.example.com', 'b.example.com'] }], keys: [{ id: 'main', host: 'api.example.com', header: 'X-Key' }],
      accounts: [{ id: 'notes', name: 'Notes', authorize: 'https://login.example.com/a', token: 'https://login.example.com/t', client: 'my-app', scopes: ['notes.read'], hosts: ['api.example.com'] }],
    });
    writeFileSync(join(repository.folder, 'example.json'), JSON.stringify({ answers: [{ ask: 'puffin.fetch', gives: { status: 200, headers: {}, body: 'made up' } }] }));
    await eventually(async () => expect(await ask('puffin', 'fetch', { key: 'main', url: '/x' })).toMatchObject({ body: 'made up' }));
    expect(await ask('puffin', 'fetch', { account: 'notes', url: 'https://api.example.com/x' })).toMatchObject({ body: 'made up' });
    await expect(ask('puffin', 'fetch', { key: 'other', url: '/x' })).rejects.toThrow('There is no key “other” in plugin.json.');
    await expect(ask('puffin', 'fetch', { account: 'other', url: 'https://api.example.com/x' })).rejects.toThrow('There is no account “other” in plugin.json.');
    await expect(ask('puffin', 'fetch', { account: 'notes', url: 'https://b.example.com/x' })).rejects.toThrow('The account “notes” is not for b.example.com.');

    const from = { pluginId: seen.at(-1)!.pluginId, hash: seen.at(-1)!.hash!, projectId: null, chatId: null };
    await client.ask('unwatchPlugin', { watchId: 'preview' });
    await expect(client.ask('callPlugin', { pluginId: 'puffin', name: 'about', params: {}, from })).rejects.toThrow('not there any more');
  });
});
