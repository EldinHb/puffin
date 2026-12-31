import { chmodSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { eventually, naming } from './engine-client.ts';
import { beginIn } from './several-client.ts';
import { accept, begin, copy, filesIn, git, read, result, restart, results } from './worktree-client.ts';

// A question after finished work, in real copies with real git: what waits to be accepted stays as it is. The agent
// runs each message as a command, and `true` is a question that changes no files.

test('a question keeps the open result, to be accepted', async () => {
  const work = await begin('echo one > one.txt');
  const before = result(work);
  await work.say('true');
  expect([results(work).length, result(work)]).toEqual([1, before]);
  expect(await accept(work)).toMatchObject({ ok: true });
  expect([result(work).state, read('one.txt')]).toEqual(['accepted', 'one\n']);
});

test('also when the tests ran, and it still says how they went', async () => {
  const work = await begin('echo one > one.txt', { test: 'cat one.txt' });
  const before = result(work);
  expect(before.repositories[0]!.tests).toMatchObject({ state: 'passed' });
  await work.say('true');
  expect([results(work).length, result(work)]).toEqual([1, before]);
  expect(await accept(work)).toMatchObject({ ok: true });
  expect(git('show', '--name-only', '--format=', 'HEAD')).toBe('one.txt');
});

test('what the tests wrote into the copy does not take the place of the result, and comes with the next work', async () => {
  const work = await begin('echo one > one.txt', { test: 'echo ran > report.txt' });
  const before = result(work);
  await work.say('true');
  await work.say('true');
  expect([results(work).length, result(work)]).toEqual([1, before]);
  await work.say('echo two > two.txt');
  expect(results(work).map(({ state }) => state)).toEqual(['replaced', 'open']);
  expect(filesIn(work)).toEqual(['added one.txt', 'added report.txt', 'added two.txt']);
});

test('a file that was changed by hand since the tests ran comes on the card', async () => {
  const work = await begin('echo one > one.txt', { test: 'echo ran > report.txt' });
  writeFileSync(join(copy(work).folder, 'mine.txt'), 'mine\n');
  await work.say('true');
  expect(results(work).map(({ state }) => state)).toEqual(['replaced', 'open']);
  expect(filesIn(work)).toEqual(['added mine.txt', 'added one.txt', 'added report.txt']);
});

test('work that Puffin could not look at before is not left out by a question after it', async () => {
  const work = await begin('echo one > one.txt', { test: 'cat one.txt' });
  await work.say('echo two > two.txt; echo no > no.txt; chmod 000 no.txt');
  expect(result(work).problem).toMatchObject({ code: 'outdated' });
  chmodSync(join(copy(work).folder, 'no.txt'), 0o644);
  await work.say('true');
  expect(result(work)).toMatchObject({ state: 'open', problem: null });
  expect(filesIn(work)).toEqual(['added no.txt', 'added one.txt', 'added two.txt']);
  expect(await accept(work)).toMatchObject({ ok: true });
  expect(read('two.txt')).toBe('two\n');
});

test('a repository that may only be read from now on leaves the card, also when its tests ran', async () => {
  const work = await beginIn([['shop', 'change']], 'true');
  const [garden, shop] = work.client.chat(work.chatId).chat.repositories.map(({ repositoryId }) => repositoryId);
  await work.client.ask('updateRepository', { repositoryId: garden!, test: 'cat a.txt' });
  await work.say('echo x >> a.txt; echo x > ../shop/new.txt');
  expect(result(work).repositories).toHaveLength(2);
  await work.client.ask('updateChat', { chatId: work.chatId, repositories: [{ repositoryId: garden!, access: 'change' }, { repositoryId: shop!, access: 'read' }] });
  await work.say('true');
  expect(result(work).repositories.map(({ repositoryId }) => repositoryId)).toEqual([garden]);
  expect(await accept(work)).toMatchObject({ ok: true });
});

test('also when the tests took away all that it changed', async () => {
  const work = await begin('echo one > one.txt', { test: 'rm -f one.txt' });
  const before = result(work);
  await work.say('true');
  expect([results(work).length, result(work)]).toEqual([1, before]);
  expect(await accept(work)).toMatchObject({ ok: true });
  expect(read('one.txt')).toBe('one\n');
});

test('taking that question back, or throwing away and bringing back, keeps it too', async () => {
  const work = await begin('echo one > one.txt', { test: 'rm -f one.txt' });
  const { repositories } = result(work);
  await work.say('true');
  await work.client.ask('rewind', { chatId: work.chatId, turnId: work.client.chat(work.chatId).turns.at(-1)!.id });
  expect(result(work)).toMatchObject({ state: 'open', problem: null, repositories });
  await work.client.ask('throwAwayResult', naming(result(work)));
  await work.client.ask('bringBackResult', naming(result(work)));
  expect(result(work)).toMatchObject({ state: 'open', problem: null, repositories });
  expect(await accept(work)).toMatchObject({ ok: true });
  expect(read('one.txt')).toBe('one\n');
});

test('a card that was looked at again counts as it is, not as its tests had left it before', async () => {
  const work = await begin('echo one > one.txt', { test: 'cat one.txt' });
  const { repositoryId } = work.client.chat(work.chatId).chat.repositories[0]!;
  await work.client.ask('updateRepository', { repositoryId, test: null });
  writeFileSync(join(copy(work).folder, 'one.txt'), 'by hand\n');
  await work.client.ask('lookAgain', naming(result(work)));
  // The agent puts back what was there.
  await work.say('echo one > one.txt');
  expect(results(work).map(({ state }) => state)).toEqual(['replaced', 'open']);
  expect(await accept(work)).toMatchObject({ ok: true });
  expect(read('one.txt')).toBe('one\n');
});

test('tests that begin again on a copy that was changed by hand do not hide that change', async () => {
  const work = await begin('echo one > one.txt');
  const { repositoryId } = work.client.chat(work.chatId).chat.repositories[0]!;
  await work.client.ask('updateRepository', { repositoryId, test: 'sleep 30' });
  await work.client.ask('sendMessage', { chatId: work.chatId, text: 'echo two > two.txt' });
  await eventually(() => expect(result(work).repositories[0]!.tests?.state).toBe('running'));
  // The engine goes down during the tests, the user changes a file, and only then they run again.
  const again = await restart(work.chatId);
  await eventually(() => expect(result(again).repositories[0]!.tests?.state).toBe('stopped'));
  await again.client.ask('updateRepository', { repositoryId, test: 'true' });
  writeFileSync(join(copy(again).folder, 'mine.txt'), 'mine\n');
  await again.client.ask('chooseBranch', { chatId: again.chatId, places: [{ repositoryId, branch: 'main' }] });
  await eventually(() => expect(result(again).repositories[0]!.tests?.state).toBe('passed'));
  await again.say('true');
  expect(filesIn(again)).toEqual(['added mine.txt', 'added one.txt', 'added two.txt']);
});

test('also when the question comes while the tests run', async () => {
  const work = await begin('echo one > one.txt');
  await work.client.ask('updateRepository', { repositoryId: work.client.chat(work.chatId).chat.repositories[0]!.repositoryId, test: 'echo ran > report.txt; sleep 600' });
  await work.client.ask('sendMessage', { chatId: work.chatId, text: 'echo two > two.txt' });
  await eventually(() => expect(result(work).repositories[0]!.tests?.state).toBe('running'));
  await eventually(() => expect(existsSync(join(copy(work).folder, 'report.txt'))).toBe(true));
  const before = result(work);
  await work.client.ask('sendMessage', { chatId: work.chatId, text: 'true' });
  await eventually(() => expect(work.client.chat(work.chatId).turns).toHaveLength(3));
  await eventually(() => expect(work.client.chat(work.chatId).turns.at(-1)!.state).toBe('done'));
  expect([results(work).length, result(work).id, filesIn(work)]).toEqual([2, before.id, ['added one.txt', 'added two.txt']]);
  await work.client.ask('removeChat', { chatId: work.chatId }); // Its tests run again.
});
