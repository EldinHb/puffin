import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { expect, test } from 'vitest';
import type { Access, ProjectRepository, RepositoryItem } from '../src/protocol/index.ts';
import { eventually, firstOf, naming, online, openTrusted } from './engine-client.ts';
import { accept, copiesRoot, gitIn, home, inputs, problemOf, read, result, results, settled, write, type Begun } from './worktree-client.ts';

// A chat in several repositories, with real git. "garden" is there already; the others lie around it.

function make(path: string) {
  const folder = join(home, path);
  mkdirSync(folder, { recursive: true });
  gitIn(folder, 'init', '-q');
  write('b.txt', `${path}\n`, folder);
  gitIn(folder, 'add', '.');
  gitIn(folder, 'commit', '-qm', 'start');
  return folder;
}

/** Starts a chat in "garden" and these, in this order. */
async function beginIn(others: [string, Access][], text: string): Promise<Begun & { folders: string[] }> {
  const client = await online();
  await eventually(() => expect(client.state.agents).toHaveLength(1));
  const projectId = await openTrusted(client, join(home, 'garden'));
  const repositories: ProjectRepository[] = [{ repositoryId: firstOf(client, projectId).id, access: 'change' }];
  const folders = [join(home, 'garden')];
  for (const [name, access] of others) {
    folders.push(existsSync(join(home, name)) ? join(home, name) : make(name));
    repositories.push({ repositoryId: firstOf(client, await openTrusted(client, folders.at(-1)!)).id, access });
  }
  await client.ask('updateProject', { projectId, repositories });
  const { chatId } = await client.ask('startChat', { projectId, agentId: 'fake', modelId: 'fake-large', effortId: 'high', text });
  await settled(client, chatId, 1);
  const say = async (more: string) => {
    const count = client.chat(chatId).turns.length;
    await client.ask('sendMessage', { chatId, text: more });
    await settled(client, chatId, count + 1);
  };
  return { client, chatId, say, folders };
}

const nameOf = ({ client }: Begun, id: string) => client.state.repositories.find((one) => one.id === id)!.name;
const grouped = (begun: Begun) => Object.fromEntries(result(begun).repositories.map(({ repositoryId, files }) => [nameOf(begun, repositoryId), files.map(({ path, change }) => `${change} ${path}`)]));
const copies = ({ client, chatId }: Begun) => client.chat(chatId).chat.repositories.map(({ worktree }) => worktree!);
const heads = (folders: string[]) => folders.map((folder) => Number(gitIn(folder, 'rev-list', '--count', 'main')));

test('the copies lie as the repositories do, and one Accept brings the work into all of them', async () => {
  const begun = await beginIn([['shop', 'change'], ['tools/api', 'change']], 'echo x >> a.txt; echo x > ../shop/new.txt; echo x >> ../tools/api/b.txt; cat ../tools/api/b.txt');
  const all = copies(begun);
  const root = dirname(all[0]!.top);
  expect(root.startsWith(copiesRoot)).toBe(true);
  expect(all.map(({ top }) => relative(root, top))).toEqual(['garden', 'shop', 'tools/api']);
  expect(begun.client.texts(begun.chatId).at(-1)).toBe('tools/api\nx\n');
  expect(inputs[0]!.about).toContain('copies of 3 repositories');
  expect(grouped(begun)).toEqual({ garden: ['changed a.txt'], shop: ['added new.txt'], api: ['changed b.txt'] });
  expect(begun.client.chat(begun.chatId).items.filter((item) => item.kind === 'step').map((item) => item.title)).toEqual(['Make a copy of garden to work in', 'Make a copy of shop to work in', 'Make a copy of api to work in']);

  // One of them cannot take it, so none changes.
  writeFileSync(join(begun.folders[2]!, 'b.txt'), 'the user\n');
  expect(await accept(begun)).toMatchObject({ ok: false, problem: { code: 'cannot-accept', message: expect.stringMatching(/^api: .*b\.txt/) as unknown } });
  expect([heads(begun.folders), result(begun).state]).toEqual([[1, 1, 1], 'open']);
  gitIn(begun.folders[2]!, 'checkout', '-q', 'b.txt');
  expect(await accept(begun)).toMatchObject({ ok: true });
  expect([heads(begun.folders), result(begun).state]).toEqual([[2, 2, 2], 'accepted']);
  expect(result(begun).repositories.map(({ accepted }) => accepted!.commit)).toEqual(begun.folders.map((folder) => gitIn(folder, 'rev-parse', 'main')));
  expect(readFileSync(join(begun.folders[1]!, 'new.txt'), 'utf8')).toBe('x\n');
  // A repository without work is not in the next one.
  await begun.say('echo y >> ../shop/new.txt');
  expect(grouped(begun)).toEqual({ shop: ['changed new.txt'] });
});

test('what changes in a repository that is only read is said, and stays out', async () => {
  const begun = await beginIn([['shop', 'read']], 'echo x >> a.txt; echo x >> ../shop/b.txt; echo y > ../shop/c.txt');
  expect(inputs[0]!.repositories.map(({ access }) => access)).toEqual(['change', 'read']);
  expect(inputs[0]!.about).toMatch(/shop, only to read/);
  expect(grouped(begun)).toEqual({ garden: ['changed a.txt'] });
  const said = () => begun.client.chat(begun.chatId).items.filter((item) => item.kind === 'step' && item.title === 'Leave out what changed in shop');
  expect(said()).toMatchObject([{ detail: expect.stringMatching(/: b\.txt, c\.txt$/) as unknown }]);
  await begun.say('echo more >> a.txt');
  expect(said()).toHaveLength(1);
  expect(await accept(begun)).toMatchObject({ ok: true });
  expect([heads(begun.folders), read('b.txt', begun.folders[1]), gitIn(begun.folders[1]!, 'status', '--porcelain')]).toEqual([[2, 1], 'shop\n', '']);

  // The user allows changes from now on, and then only reading again.
  const [garden, shop] = begun.client.chat(begun.chatId).chat.repositories.map(({ repositoryId }) => repositoryId);
  const allow = (access: Access) => begun.client.ask('updateChat', { chatId: begun.chatId, repositories: [{ repositoryId: garden!, access: 'change' }, { repositoryId: shop!, access }] });
  await allow('change');
  await begun.say('echo z > ../shop/z.txt');
  expect(grouped(begun)).toEqual({ shop: ['changed b.txt', 'added c.txt', 'added z.txt'] });
  await allow('read');
  expect(await accept(begun)).toMatchObject({ ok: false, problem: { message: 'This chat may only read it now. Nothing was changed.' } });
  expect(heads(begun.folders)).toEqual([2, 1]);
  await begun.say('true');
  expect(results(begun).at(-1)!.state).toBe('replaced');
});

test('throwing away, bringing back and rewinding are for all repositories together, also for one that came later', async () => {
  const begun = await beginIn([['shop', 'change']], 'echo 1 >> a.txt; echo 1 > ../shop/new.txt');
  const late = make('late');
  const asking = begun.client.ask('sendMessage', { chatId: begun.chatId, text: `@add ${late} change: echo 2 > new.txt; pwd` });
  await asking;
  const question = () => begun.client.chat(begun.chatId).items.findLast((item): item is RepositoryItem => item.kind === 'repository');
  await eventually(() => expect(question()?.state).toBe('open'));
  const { brings } = begun.client.state.repositories.find(({ id }) => id === question()!.repositoryId)!;
  await begun.client.ask('answerRepository', { ...naming(question()!), answer: { access: 'change', forProject: false, trusts: brings } });
  await settled(begun.client, begun.chatId, 2);
  expect(begun.client.texts(begun.chatId).at(-1)).toBe(`${join(dirname(copies(begun)[0]!.top), 'late')}\n`);
  // The agent has it from then on.
  expect([inputs[1]!.repositories.map(({ name }) => name), inputs[1]!.about?.includes('copies of 3')]).toEqual([['garden', 'shop', 'late'], true]);
  const whole = { garden: ['changed a.txt'], shop: ['added new.txt'], late: ['added new.txt'] };
  expect(grouped(begun)).toEqual(whole);

  const there = () => copies(begun).map(({ folder }) => gitIn(folder, 'status', '--porcelain'));
  const changed = there();
  await begun.client.ask('throwAwayResult', naming(result(begun)));
  expect(there()).toEqual(['', '', '']);
  await begun.client.ask('bringBackResult', naming(result(begun)));
  expect(there()).toEqual(changed);

  // Back to before the third was there.
  await begun.client.ask('rewind', { chatId: begun.chatId, turnId: begun.client.chat(begun.chatId).turns[1]!.id });
  expect(there()).toEqual([changed[0], changed[1], '']);
  await begun.client.ask('undoRewind', { chatId: begun.chatId });
  expect([there(), grouped(begun)]).toEqual([changed, whole]);
  expect(await accept(begun)).toMatchObject({ ok: true });
  expect(heads([...begun.folders, late])).toEqual([2, 2, 2]);
});

test('newer commits in one of them that clash go to the agent, with paths from where it works', async () => {
  const begun = await beginIn([['shop', 'change']], 'echo mine > ../shop/b.txt; echo x >> a.txt');
  write('b.txt', 'theirs\n', begun.folders[1]);
  gitIn(begun.folders[1]!, 'commit', '-qam', 'newer');
  expect(await accept(begun)).toMatchObject({ ok: false, problem: { code: 'conflict', message: expect.stringMatching(/^shop: .*b\.txt/) as unknown } });
  expect(heads(begun.folders)).toEqual([1, 2]);
  await begun.client.ask('solveConflict', naming(result(begun)));
  await settled(begun.client, begun.chatId, 2);
  expect(inputs[1]!.prompt).toContain('in ../shop/b.txt.');
  expect(readFileSync(join(copies(begun)[1]!.folder, 'b.txt'), 'utf8')).toContain('<<<<<<<');
  await begun.say('echo both > ../shop/b.txt');
  expect(await accept(begun)).toMatchObject({ ok: true });
  expect([heads(begun.folders), read('b.txt', begun.folders[1])]).toEqual([[2, 3], 'both\n']);
});

test('copies that are gone come back for all, with the work in them', async () => {
  const begun = await beginIn([['shop', 'change']], 'echo 1 >> a.txt; echo 1 > ../shop/new.txt');
  rmSync(dirname(copies(begun)[0]!.top), { recursive: true });
  await begun.say('cat ../shop/new.txt; tail -1 a.txt');
  expect([begun.client.texts(begun.chatId).at(-1), problemOf(begun)]).toEqual(['1\n1\n', null]);
  expect(await accept(begun)).toMatchObject({ ok: true });
  expect(heads(begun.folders)).toEqual([2, 2]);
});

test('two folders of one git repository cannot stand beside each other', async () => {
  const mono = make('mono');
  for (const part of ['web', 'api']) write(`${part}/x.txt`, 'x\n', mono);
  gitIn(mono, 'worktree', 'add', '-q', '-b', 'linked', join(home, 'linked'));
  const client = await online();
  const idIn = async (folder: string) => firstOf(client, await openTrusted(client, folder)).id;
  const projectId = await openTrusted(client, join(home, 'garden'));
  const together = async (one: string, other: string) => {
    const repositories = [{ repositoryId: await idIn(one), access: 'change' as const }, { repositoryId: await idIn(other), access: 'read' as const }];
    return client.request('updateProject', { projectId, repositories });
  };
  for (const [one, other] of [[join(mono, 'web'), join(mono, 'api')], [mono, join(home, 'linked')]] as const) {
    expect(await together(one, other)).toMatchObject({ ok: false, problem: { message: expect.stringContaining('belong to the same git repository') as unknown } });
  }
  expect(await together(join(mono, 'web'), join(home, 'garden'))).toMatchObject({ ok: true });
});
