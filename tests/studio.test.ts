import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { z } from 'zod';
import { lookAtCode } from '../src/engine/studio-check.ts';
import { docsOf, offered, TOPICS, typeOf, WORDS } from '../src/engine/studio-docs.ts';
import { files } from '../src/plugins/files/contract.ts';
import { git } from '../src/plugins/git/contract.ts';
import { search } from '../src/plugins/search/contract.ts';
import { Manifest, type StepItem } from '../src/protocol/index.ts';
import { eventually, online, type TestClient } from './engine-client.ts';

// Plugin Studio: a project for a plugin, what its agents can look up and check, and installing what a chat made.

const contracts = { files: files.contract, git: git.contract, search: search.contract };
const manifest = (more: object = {}) => Manifest.parse({ id: 'mine', name: 'Mine', description: '', version: '1', api: 1, ...more });
const code = (all: Record<string, string>) => new Map(Object.entries(all).map(([path, text]) => [path, Buffer.from(text)]));

describe('what an agent can look up', () => {
  test('every call has words, and no word is about something that is not there', () => {
    expect(offered(contracts).map(({ key }) => key).sort()).toEqual(Object.keys(WORDS).sort());
  });

  test('a call says its right and its exact shape', () => {
    const text = docsOf('calls', 'git.log', contracts);
    expect(text).toContain('It needs the right “git:read”');
    expect(text).toMatch(/after: string \| null/);
    expect(text).toMatch(/branch\?: string/);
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
  const good = { 'a.html': '<script type="module" src="puffin/kit.js"></script><a href="#x">x</a>', 'a.js': `import { b } from './lib/b.js';\npuffin.watch('git', 'state', {}, show);\npuffin.call('mine', 'own', {});`, 'lib/b.js': `import '../a.js';`, 'main.js': `import { createHash } from 'node:crypto';` };
  expect(said(['git:read'], good)).toEqual([]);
  expect(said([], good)).toEqual([expect.stringContaining('a.js: “git.state” needs the right “git:read”')]);
  expect(said(['git:read', 'notify'], good)).toEqual([expect.stringContaining('No code here seems to use “notify”')]);
  expect(said([], { 'a.js': `puffin.call('git', 'push')` })).toEqual([expect.stringContaining('There is no “git.push”')]);
  expect(said(['git:read'], { 'a.js': `puffin.call('git', 'state')` })).toEqual([expect.stringContaining('goes with puffin.watch')]);
  expect(said([], { 'a.js': `import x from 'react';` })).toEqual([expect.stringContaining('“react” cannot be loaded')]);
  expect(said([], { 'a.js': `import './no.js';` })).toEqual([expect.stringContaining('there is no such file')]);
  expect(said([], { 'a.html': '<script src="https://cdn.example.com/x.js"></script>', 'a.js': `fetch('https://api.example.com')` })).toEqual([expect.stringContaining('https://cdn.example.com/x.js'), expect.stringContaining('The fetch of the browser')]);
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
    expect(client.texts(chatId).at(-1)).toBe('Nothing is wrong. The user can install it.');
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

  test('names: two alike get their own id, and one that looks like Puffin is refused', async () => {
    expect((await begin('Tide times')).project.studio).toBe('tide-times');
    expect((await begin('Tide times')).project.studio).toBe('tide-times-2');
    expect((await begin('潮汐')).project.studio).toBe('plugin');
    await expect(client.ask('startStudio', { name: 'Puffin Updates', from: null })).rejects.toThrow('looks like');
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
});
