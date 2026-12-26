import { existsSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, expect, test, vi } from 'vitest';
import { Worktrees } from '../src/engine/worktrees.ts';
import { answerCard, answers, asked, ended, pull, repo, rounds, thread, turns, watched, works, type Watched } from './watch-client.ts';
import { copiesRoot, copy, git, gitIn, project, read, write } from './worktree-client.ts';

// Each round of a watch begins with a new copy, and the setup runs in it again. The work of earlier rounds
// comes from the pull request. Within a round, a copy that is made again has the work of that round.

const SETUP = 'echo setup >> a.txt; echo setup > made.txt';
const SET_UP = 'one\ntwo\nthree\nfour\nfive\nsetup\n';

const there = (path: string) => gitIn(repo.git, 'show', `warm:${path}`);
const filesOf = ({ client, chatId }: Watched, round: number) => rounds(client, chatId)[round]!.files.map(({ path }) => path).sort();
const removeCopy = () => rmSync(copiesRoot, { recursive: true, force: true });

/** Writes these files, each time the next ones. */
const makes = (...each: Record<string, string>[]) => {
  let count = 0;
  works(async (input) => {
    for (const [path, text] of Object.entries(each[count++]!)) write(path, text, input.repositories[0].folder);
    await answers(input, {});
  });
};

// Such a link is turned to the copy, and that is kept as what the setup made before the setup itself runs.
beforeEach(() => {
  symlinkSync(join(project, 'a.txt'), join(project, 'link'));
  git('add', 'link');
  git('commit', '-qm', 'a link');
  git('switch', '-q', 'warm');
  git('merge', '-q', '--no-edit', 'main');
  git('push', '-q', 'origin', 'warm');
  pull.headOid = git('rev-parse', 'warm');
  git('switch', '-q', 'main');
});

async function begun(test?: string) {
  const one = await watched();
  await one.client.ask('updateRepository', { repositoryId: one.repositoryId, setup: SETUP, ...(test && { test }) });
  return one;
}

test('after a copy is deleted, the next round has the work of the earlier one', async () => {
  const one = await begun();
  makes({ 'n.txt': '1\n' }, { 'm.txt': '2\n' });
  thread('Do it.');
  await ended(one.client, one.chatId);
  removeCopy();
  thread('And this.');
  await ended(one.client, one.chatId, 2);
  expect([filesOf(one, 0), filesOf(one, 1)]).toEqual([['n.txt'], ['m.txt']]);
  expect([there('n.txt'), there('m.txt'), read('n.txt', copy(one as never).folder)]).toEqual(['1', '2', '1\n']);
  // The agent proposed no message, and the words of the comments are not taken for one.
  expect(gitIn(repo.git, 'log', '-2', '--format=%s', 'warm')).toMatch(/^(Work on the comments of pull request \d+\n?){2}$/);
});

test('a copy that is deleted within a round comes back with the work of that round and the earlier one', async () => {
  const one = await begun('test ! -e bad.txt');
  makes({ 'n.txt': '1\n' });
  thread('Do it.');
  await ended(one.client, one.chatId);
  const real = Object.getOwnPropertyDescriptor(Worktrees.prototype, 'run')!.value as Worktrees['run'];
  // Gone as soon as the tests failed in it.
  const run = vi.spyOn(Worktrees.prototype, 'run').mockImplementation(async function (this: Worktrees, ...given) {
    const did = await real.apply(this, given);
    if (!did.hasWorked) removeCopy();
    return did;
  });
  const seen: boolean[] = [];
  works(async (input) => {
    const { folder } = input.repositories[0];
    if (turns.length === 2) for (const path of ['m.txt', 'bad.txt']) write(path, '2\n', folder);
    else {
      seen.push(...['n.txt', 'm.txt', 'bad.txt'].map((path) => existsSync(join(folder, path))));
      rmSync(join(folder, 'bad.txt'), { force: true });
    }
    await answers(input, {});
  });
  thread('And this.');
  await ended(one.client, one.chatId, 2, 45_000);
  run.mockRestore();
  expect([turns.length, seen]).toEqual([3, [true, true, true]]);
  expect([filesOf(one, 1), there('n.txt'), there('m.txt')]).toEqual([['m.txt'], '1', '2']);
}, 120_000);

test('what the agent makes just as the setup did is its work, because a round begins without that', async () => {
  const one = await begun();
  makes({ 'a.txt': SET_UP, 'made.txt': 'setup\n' });
  thread('Do what the setup does.');
  await ended(one.client, one.chatId);
  expect(filesOf(one, 0)).toEqual(['a.txt', 'made.txt']);
  // Nobody changed anything by hand.
  expect(one.client.chat(one.chatId).items.flatMap((item) => (item.kind === 'step' ? [item.title] : []))).toEqual(['Make a copy to work in', 'Set up the copy']);
});

test('a round pushes a link into the project as it is for the user, and not one that was there already', async () => {
  const one = await begun();
  works(async (input) => {
    const { folder } = input.repositories[0];
    symlinkSync(join(folder, 'b.txt'), join(folder, `link-${turns.length}`));
    await answers(input, {});
  });
  thread('Make a link.');
  // Puffin does not push a link by itself.
  await answerCard(one.client, await asked(one.client, one.chatId, 'sensitive'));
  await ended(one.client, one.chatId);
  thread('And another.');
  await answerCard(one.client, await asked(one.client, one.chatId, 'sensitive'));
  await ended(one.client, one.chatId, 2);
  expect([filesOf(one, 0), filesOf(one, 1)]).toEqual([['link-1'], ['link-2']]);
  expect(['link', 'link-1', 'link-2'].map(there)).toEqual([join(project, 'a.txt'), join(project, 'b.txt'), join(project, 'b.txt')]);
});

test('a folder that the agent makes a link or a file, just as the setup does, is its work', async () => {
  git('switch', '-q', 'warm');
  for (const path of ['d/x.txt', 'e/x.txt']) write(path, 'x\n');
  git('add', '.');
  git('commit', '-qm', 'folders');
  git('push', '-q', 'origin', 'warm');
  pull.headOid = git('rev-parse', 'warm');
  git('switch', '-q', 'main');
  const one = await watched();
  await one.client.ask('updateRepository', { repositoryId: one.repositoryId, setup: 'rm -rf d e; ln -s b.txt d; echo setup > e' });
  works(async (input) => {
    const { folder } = input.repositories[0];
    for (const name of ['d', 'e']) rmSync(join(folder, name), { recursive: true });
    symlinkSync('b.txt', join(folder, 'd'));
    writeFileSync(join(folder, 'e'), 'setup\n');
    await answers(input, {});
  });
  thread('Do what the setup does.');
  await answerCard(one.client, await asked(one.client, one.chatId, 'sensitive'));
  await ended(one.client, one.chatId);
  expect(filesOf(one, 0)).toEqual(['d', 'd/x.txt', 'e', 'e/x.txt']);
  expect([there('d'), there('e')]).toEqual(['b.txt', 'setup']);
  // The setup did nothing there: the agent began without it.
  expect(one.client.chat(one.chatId).items.flatMap((item) => (item.kind === 'result' ? item.repositories : [])).map(({ notes }) => notes)).toEqual([undefined]);
});
