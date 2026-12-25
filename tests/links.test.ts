import { lstatSync, readlinkSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import type { RepositoryItem } from '../src/protocol/index.ts';
import { eventually, naming } from './engine-client.ts';
import { accept, begin, copiesRoot, copy, filesIn, git, gitIn, home, project, read, result, results, settled, write, type Begun } from './worktree-client.ts';
import { beginIn, copies, grouped, make } from './several-client.ts';

// A link by full path into the project leads into the copy there, and to the project everywhere else: on the
// card, in a commit and on the branch of the user.

const inCopy = (begun: Begun, path: string) => join(copy(begun).folder, path);
const leadsTo = (begun: Begun, path: string) => readlinkSync(inCopy(begun, path));
const isThere = (begun: Begun, path: string) => lstatSync(inCopy(begun, path), { throwIfNoEntry: false }) !== undefined;
const onMain = (path: string, folder = project) => gitIn(folder, 'show', `main:${path}`);

/** The user commits a link, or one that leads somewhere else. */
function link(path: string, target: string) {
  rmSync(join(project, path), { force: true });
  symlinkSync(target, join(project, path));
  git('add', path);
  git('commit', '-qm', `link ${path}`);
}

test.each(['Accept', 'an update'])('a link that the user commits later comes with %s, is on no card, and stays theirs', async (how) => {
  const begun = await begin('echo 1 > n.txt');
  const comes = async () => {
    if (how === 'Accept') expect(await accept(begun)).toMatchObject({ ok: true });
    else await begun.client.ask('solveConflict', naming(result(begun)));
  };
  link('link', join(project, 'a.txt'));
  link('hidden', join(project, '.git/config'));
  link('beside', 'a.txt');
  await comes();
  await eventually(() => expect(isThere(begun, 'beside')).toBe(true));
  await eventually(() => expect(['link', 'hidden', 'beside'].map((path) => leadsTo(begun, path))).toEqual([inCopy(begun, 'a.txt'), inCopy(begun, '.git/config'), 'a.txt']));
  await begun.say('echo 2 > m.txt');
  expect(filesIn(begun)!.sort()).toEqual(['added m.txt', ...(how === 'Accept' ? [] : ['added n.txt'])]);

  link('link', join(project, 'b.txt'));
  await comes();
  await eventually(() => expect(leadsTo(begun, 'link')).toBe(inCopy(begun, 'b.txt')));
  await begun.say('echo 3 > o.txt');
  expect(filesIn(begun)).not.toEqual(expect.arrayContaining([expect.stringContaining('link')]));
  expect(await accept(begun)).toMatchObject({ ok: true });
  expect(['link', 'hidden', 'beside'].map((path) => onMain(path))).toEqual([join(project, 'b.txt'), join(project, '.git/config'), 'a.txt']);
});

test('a link that the agent makes or changes by full path leads to the project after Accept, and one beside it stays', async () => {
  link('old', join(project, 'a.txt'));
  const begun = await begin('ln -s "$PWD/a.txt" new; ln -sf "$PWD/b.txt" old; ln -s a.txt beside; ln -s /usr/bin/true away');
  const card = ['added away', 'added beside', 'added new', 'changed old'];
  expect(filesIn(begun)!.sort()).toEqual(card);

  // In a copy that is made again they lead to that copy, before anybody accepted them.
  rmSync(copiesRoot, { recursive: true, force: true });
  await begun.say('echo more >> new; echo 1 > n.txt');
  expect(['new', 'old'].map((path) => leadsTo(begun, path))).toEqual([inCopy(begun, 'a.txt'), inCopy(begun, 'b.txt')]);
  expect(read('a.txt', copy(begun).folder)).toContain('more');
  expect(filesIn(begun)!.sort()).toEqual([...card, 'added n.txt', 'changed a.txt'].sort());

  expect(await accept(begun)).toMatchObject({ ok: true });
  expect(['new', 'old', 'beside', 'away'].map((path) => onMain(path))).toEqual([join(project, 'a.txt'), join(project, 'b.txt'), 'a.txt', '/usr/bin/true']);
  await eventually(() => expect(leadsTo(begun, 'new')).toBe(inCopy(begun, 'a.txt')));
  await begun.say('echo 2 > m.txt');
  expect(filesIn(begun)).toEqual(['added m.txt']);

  // The agent leads it elsewhere, and that is work again.
  await begun.say('rm m.txt; ln -sf "$PWD/b.txt" new');
  expect(filesIn(begun)).toContain('changed new');
  expect(await accept(begun)).toMatchObject({ ok: true });
  expect(onMain('new')).toBe(join(project, 'b.txt'));
});

test('a link from one repository into another leads to that of the user', async () => {
  const begun = await beginIn([['shop', 'change']], 'ln -s "$(cd ../shop && pwd)/b.txt" to-shop; echo 1 > ../shop/n.txt');
  expect(leadsTo(begun, 'to-shop')).toBe(join(copies(begun)[1]!.folder, 'b.txt'));
  expect(grouped(begun)).toEqual({ garden: ['added to-shop'], shop: ['added n.txt'] });
  expect(await accept(begun)).toMatchObject({ ok: true });
  expect(onMain('to-shop')).toBe(join(home, 'shop/b.txt'));

  // One of the user leads to the other copy, also when it came in later, and is no work.
  write('c.txt', 'c\n', begun.folders[1]);
  gitIn(begun.folders[1]!, 'add', '.');
  gitIn(begun.folders[1]!, 'commit', '-qm', 'c');
  link('mine', join(home, 'shop/b.txt'));
  await begun.say('echo 2 > m.txt');
  expect(await accept(begun)).toMatchObject({ ok: true });
  await eventually(() => expect(leadsTo(begun, 'mine')).toBe(join(copies(begun)[1]!.folder, 'b.txt')));
  await begun.say('echo 3 >> mine');
  expect(grouped(begun)).toEqual({ shop: ['changed b.txt'] });
  expect([read('b.txt', begun.folders[1]), onMain('mine')]).toEqual(['shop\n', join(home, 'shop/b.txt')]);
});

test.each(['change', 'read'] as const)('a link of the user into another repository leads to its copy from the first turn on, also when that is made later or again (to %s)', async (access) => {
  const shop = make('shop');
  link('to-shop', join(shop, 'b.txt'));
  link('to-late', join(home, 'late/b.txt'));
  const begun = await beginIn([['shop', access]], 'echo 1 >> to-shop');
  const places = () => copies(begun).map(({ folder }) => folder);
  expect(leadsTo(begun, 'to-shop')).toBe(join(places()[1]!, 'b.txt'));
  expect([read('b.txt', shop), read('b.txt', places()[1])]).toEqual(['shop\n', 'shop\n1\n']);
  const card = () => (results(begun).length ? grouped(begun) : {});
  expect(card()).toEqual(access === 'change' ? { shop: ['changed b.txt'] } : {});

  // One that is asked for during a turn.
  const late = make('late');
  await begun.client.ask('sendMessage', { chatId: begun.chatId, text: `@add ${late} change: true` });
  const question = () => begun.client.chat(begun.chatId).items.findLast((item): item is RepositoryItem => item.kind === 'repository');
  await eventually(() => expect(question()?.state).toBe('open'));
  const { brings } = begun.client.state.repositories.find(({ id }) => id === question()!.repositoryId)!;
  await begun.client.ask('answerRepository', { ...naming(question()!), answer: { access: 'change', forProject: false, trusts: brings } });
  await settled(begun.client, begun.chatId, 2);
  expect(leadsTo(begun, 'to-late')).toBe(join(places()[2]!, 'b.txt'));

  rmSync(copiesRoot, { recursive: true, force: true });
  await begun.say('echo 2 >> to-late');
  expect(['to-shop', 'to-late'].map((path) => leadsTo(begun, path))).toEqual([join(places()[1]!, 'b.txt'), join(places()[2]!, 'b.txt')]);
  expect(card()).toEqual({ ...(access === 'change' && { shop: ['changed b.txt'] }), late: ['changed b.txt'] });
  expect([read('b.txt', shop), read('b.txt', late)]).toEqual(['shop\n', 'late\n']);
  // Nothing of it is said to be left out, or changed by the setup or by hand.
  const said = begun.client.chat(begun.chatId).items.flatMap((item) => (item.kind === 'step' ? [`${item.title} ${item.about ?? ''}`] : []));
  expect(said.filter((one) => /to-(shop|late)/.test(one))).toEqual([]);
});
