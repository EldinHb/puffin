import { execFile } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { expect, onTestFinished, test, vi } from 'vitest';
import { LIMITS } from '../src/engine/from-before.ts';
import { identify } from '../src/engine/leftovers.ts';
import { Worktrees } from '../src/engine/worktrees.ts';
import { asCommand } from './as-command.ts';
import { eventually, stop } from './engine-client.ts';
import { again, answerCard, answers, asked, cards, ended, pull, repo, rounds, thread, turns, watched, works, type Watched } from './watch-client.ts';
import { copiesRoot, git, gitIn, read, write } from './worktree-client.ts';

// In a watch only what the agent itself made is pushed. What was in its copy before it began can be private.

const most = { ...LIMITS };
const PRIVATE = 'the private words of the user\n';
const IN_FOLDER = 'What the agent made in this folder stays in its copy: out/.';
const pushed = () => gitIn(repo.git, 'ls-tree', '-r', '--name-only', 'warm').split('\n');
const there = (path: string) => gitIn(repo.git, 'show', `warm:${path}`);
const filesOf = ({ client, chatId }: Watched, round = 0) => rounds(client, chatId)[round]!.files.map(({ path }) => path).sort();
const notesOf = ({ client, chatId }: Watched) => client.chat(chatId).items.flatMap((item) => (item.kind === 'result' ? item.repositories.flatMap(({ notes }) => notes ?? []) : []));
const run = async (command: string, cwd: string) => (await promisify(execFile)('/bin/sh', ['-c', command], { cwd })).stdout;

/** The user ignores `out/` and `local.cfg` since after the pull request began, or before with `isOld`. */
async function begun({ setup = 'mkdir -p out; echo built > out/built.js', test: tests, isOld = false }: { setup?: string; test?: string; isOld?: boolean } = {}) {
  write('.gitignore', 'out/\nlocal.cfg\n');
  git('add', '.gitignore');
  git('commit', '-qm', 'ignore');
  if (isOld) {
    git('switch', '-q', 'warm');
    git('merge', '-q', '--no-edit', 'main');
    git('push', '-q', 'origin', 'warm');
    pull.headOid = git('rev-parse', 'warm');
    git('switch', '-q', 'main');
  }
  write('local.cfg', PRIVATE);
  const one = await watched({ withLeftOut: true });
  await one.client.ask('updateRepository', { repositoryId: one.repositoryId, setup, copies: ['local.cfg'], ...(tests && { test: tests }) });
  return one;
}
/** The agent does this in its copy, each time the next one. */
const does = (...each: string[]) => {
  let count = 0;
  works(async (input) => {
    await run(each[count++] ?? 'true', input.repositories[0].folder);
    await answers(input, {});
  });
};
const go = async (one: Watched, timeout?: number) => {
  const card = await asked(one.client, one.chatId, 'sensitive', timeout);
  expect(pushed()).not.toContain('local.cfg');
  await answerCard(one.client, card);
  await ended(one.client, one.chatId, 1, timeout);
  return card.text;
};

test('what the setup built and what Puffin copied stays here when only the user ignores it', async () => {
  const one = await begun();
  does('ls local.cfg out/built.js && echo better > a.txt');
  thread('Do it.');
  await ended(one.client, one.chatId);
  expect(filesOf(one)).toEqual(['a.txt']);
  expect(pushed()).toEqual(['.gitignore', 'a.txt', 'b.txt', 'warm.txt']);
  expect(cards(one.client, one.chatId)).toEqual([]);
  expect(notesOf(one)).toEqual(['Left out, because the setup made it: out/.', 'Left out, because Puffin copied it from your folder: local.cfg.', IN_FOLDER]);
});

test.each([
  ['in its place', 'echo more >> local.cfg'],
  ['as a new file', 'cat local.cfg > new && echo more >> new && mv new local.cfg'],
  ['with another name', 'mv local.cfg shown.cfg'],
  ['copied', 'cp local.cfg shown.cfg'],
])('the user is asked by name when the agent changes such a file: %s', async (_, command) => {
  const one = await begun();
  does(command);
  thread('Do it.');
  const text = await go(one);
  expect(text).toMatch(/(local|shown)\.cfg, which was in the copy before the agent began/);
  expect(text).not.toContain('built.js');
  expect(notesOf(one).filter((note) => note.startsWith('The same as local.cfg'))).toHaveLength(command.startsWith('cp') ? 1 : 0);
  expect(pushed().filter((path) => /cfg|out/.test(path))).toHaveLength(1);
});

test.each([
  ['moved out of it', 'mv secrets/key.txt shown.txt', 'shown.txt'],
  ['copied', 'cp secrets/key.txt shown.txt', 'shown.txt'],
  ['changed inside', 'echo more >> secrets/key.txt', 'secrets/key.txt'],
])('the user is asked about a file from a folder that they chose to copy: %s', async (_, command, name) => {
  write('secrets/key.txt', PRIVATE);
  write('secrets/other.txt', `${PRIVATE}more\n`);
  write('.gitignore', 'secrets/\n');
  git('add', '.gitignore');
  git('commit', '-qm', 'ignore');
  const one = await watched({ withLeftOut: true });
  await one.client.ask('updateRepository', { repositoryId: one.repositoryId, copies: ['secrets'] });
  does(command);
  thread('Do it.');
  const text = await go(one);
  expect(text).toContain(`${name}, which was in the copy before the agent began`);
  expect(text).not.toContain('other.txt');
  expect(pushed().filter((path) => /shown|secrets/.test(path))).toEqual([name]);
});

test('a round in which the agent only worked in such a folder says so', async () => {
  const one = await begun();
  does('echo mine > out/mine.js');
  thread('Do it.');
  const card = await asked(one.client, one.chatId, 'unclear');
  expect(card.text).toContain(`but nothing changed that Puffin sends. Left out, because the setup made it: out/. Left out, because Puffin copied it from your folder: local.cfg. ${IN_FOLDER}`);
  expect(pushed()).not.toContain('out/mine.js');
});

test('a line that the agent takes out of .gitignore is asked, and what it hid does not go along', async () => {
  const one = await begun({ isOld: true });
  does('echo "# nothing" > .gitignore && echo mine > out/mine.js && mv out moved && mkdir out && mv moved/mine.js moved/mine2.js');
  thread('Do it.');
  const text = await go(one);
  expect(text).toContain('.gitignore');
  // Nobody can tell what in such a folder was there, also under another name.
  expect(text).not.toContain('mine.js');
  expect(filesOf(one)).toEqual(['.gitignore']);
  expect(notesOf(one)).toEqual(['Left out, because the setup made them: moved/, out/.', 'Left out, because Puffin copied it from your folder: local.cfg.', 'What the agent made in these folders stays in its copy: moved/, out/.']);
  expect(pushed()).not.toContain('local.cfg');
  expect(pushed()).not.toContain('moved/built.js');
});

test('what the agent makes in a folder that Puffin copied is its own work, also in the next turn', async () => {
  const one = await begun({ test: 'test -e good.txt' });
  write('conf/local.json', PRIVATE);
  await one.client.ask('updateRepository', { repositoryId: one.repositoryId, copies: ['conf'] });
  does('echo new > conf/new.json', 'echo fixed >> conf/new.json; echo 1 > good.txt');
  thread('Do it.');
  await ended(one.client, one.chatId, 1, 60_000);
  expect(cards(one.client, one.chatId)).toEqual([]);
  expect(filesOf(one)).toEqual(['conf/new.json', 'good.txt']);
  expect(there('conf/new.json')).toBe('new\nfixed');
  expect(notesOf(one).filter((note) => note.includes('new.json'))).toEqual([]);
});

test.each([
  ['a file that was moved out of it and changed', most.time, null, 'mv big/f1.txt shown.txt; echo more >> shown.txt'],
  ['the same as one of its files', most.time, 'The same as big/f1.txt, which Puffin copied from your folder, so look whether others may see it: shown.txt.'],
  ['anything, when there was no time to compare', 0, 'Puffin could not compare this work with everything in big/, which it copied from your folder, so look whether something in it comes from there.'],
])('with a copied folder that is too large to know each file, it asks about %s', async (_, time, note, act = 'cp big/f1.txt shown.txt') => {
  onTestFinished(() => void Object.assign(LIMITS, most));
  Object.assign(LIMITS, { files: 2, time });
  const one = await begun();
  write('.gitignore', `${read('.gitignore')}big/\n`);
  git('commit', '-qam', 'big');
  for (const name of ['f1', 'f2', 'f3']) write(`big/${name}.txt`, `${PRIVATE}${name}\n`);
  await one.client.ask('updateRepository', { repositoryId: one.repositoryId, copies: ['big'] });
  does(act);
  thread('Do it.');
  const card = await asked(one.client, one.chatId, 'sensitive');
  expect(card.text).toContain('shown.txt');
  expect(pushed()).not.toContain('shown.txt');
  if (note) expect(notesOf(one)).toContain(note);
});

test('files of the project that the agent moves are its own work', async () => {
  git('switch', '-q', 'warm');
  for (const name of ['x', 'y']) write(`lib/${name}.txt`, `${name}\n`);
  git('add', 'lib');
  git('commit', '-qm', 'lib');
  git('push', '-q', 'origin', 'warm');
  pull.headOid = git('rev-parse', 'warm');
  git('switch', '-q', 'main');
  const one = await begun();
  does('mv lib src && printf "more\\n" >> src/y.txt && mv warm.txt cold.txt && printf "more\\n" >> cold.txt');
  thread('Do it.');
  await ended(one.client, one.chatId);
  expect(cards(one.client, one.chatId)).toEqual([]);
  expect(filesOf(one)).toEqual(['cold.txt', 'lib/x.txt', 'lib/y.txt', 'src/x.txt', 'src/y.txt', 'warm.txt']);
});

test('what the tests leave behind between two turns is not of the agent, also in a copy that is made again', async () => {
  const one = await begun({ test: 'echo x > report.txt; echo x >> b.txt; test -e good.txt' });
  works(async (input) => {
    const { folder } = input.repositories[0];
    write(turns.length === 1 ? 'n.txt' : 'good.txt', '1\n', folder);
    await answers(input, {});
  });
  thread('Do it.');
  await ended(one.client, one.chatId, 1, 60_000);
  expect(turns).toHaveLength(2);
  expect(filesOf(one)).toEqual(['good.txt', 'n.txt']);
  expect(there('b.txt')).toBe(read('b.txt').trim());
  rmSync(copiesRoot, { recursive: true, force: true });
  does('echo again > again.txt', 'echo second > second.txt');
  await one.client.ask('updateRepository', { repositoryId: one.repositoryId, test: 'echo x > report.txt; test -e second.txt' });
  thread('And this.');
  await ended(one.client, one.chatId, 2, 60_000);
  expect(filesOf(one, 1)).toEqual(['again.txt', 'second.txt']);
  expect(pushed().filter((path) => /cfg|out|report/.test(path))).toEqual([]);
});

test('the same in a copy that is gone between two turns of a round, and after a restart in the middle of one', async () => {
  const one = await begun({ test: 'test -e good.txt' });
  const real = Object.getOwnPropertyDescriptor(Worktrees.prototype, 'run')!.value as Worktrees['run'];
  const spy = vi.spyOn(Worktrees.prototype, 'run').mockImplementation(async function (this: Worktrees, ...given) {
    const did = await real.apply(this, given);
    if (!did.hasWorked) rmSync(copiesRoot, { recursive: true, force: true }); // Its tests failed.
    return did;
  });
  onTestFinished(() => spy.mockRestore());
  const seen: string[] = [];
  works(async (input) => {
    const { folder } = input.repositories[0];
    if (turns.length === 1) return new Promise((done) => input.signal.addEventListener('abort', done));
    seen.push(read('local.cfg', folder) + read('out/built.js', folder));
    write(turns.length === 2 ? 'n.txt' : 'good.txt', '1\n', folder);
    await answers(input, {});
  });
  thread('Do it.');
  await eventually(() => expect(turns).toHaveLength(1));
  stop();
  const client = await again(one.chatId);
  await ended(client, one.chatId, 1, 60_000);
  expect(turns).toHaveLength(3);
  expect(seen).toEqual([`${PRIVATE}built\n`, `${PRIVATE}built\n`]);
  expect(filesOf({ ...one, client })).toEqual(['good.txt', 'n.txt']);
  expect(cards(client, one.chatId)).toEqual([]);
  expect(pushed()).toEqual(['.gitignore', 'a.txt', 'b.txt', 'good.txt', 'n.txt', 'warm.txt']);
});

test('what the user has to be asked about in the first turn of a round is asked after the second', async () => {
  const one = await begun({ test: 'test -e good.txt' });
  does('echo more >> local.cfg', 'echo 1 > good.txt');
  thread('Do it.');
  expect(await go(one, 120_000)).toContain('local.cfg'); // Two whole turns.
  expect(turns).toHaveLength(2);
});

test.each([
  ['in its own group', `nohup sh -c 'sleep 4; echo late > late.txt' > /dev/null 2>&1 &`],
  ['loose from everything', `perl -MPOSIX -e 'fork && exit; POSIX::setsid(); fork && exit; sleep 4; open F, ">late.txt"; print F "late"; close F' > /dev/null 2>&1`],
])('a program that the setup leaves running has ended before the agent begins: %s', async (_, setup) => {
  const one = await begun({ setup });
  works(async (input) => {
    await sleep(6000);
    expect(existsSync(join(input.repositories[0].folder, 'late.txt'))).toBe(false);
    write('a.txt', 'better\n', input.repositories[0].folder);
    await answers(input, {});
  });
  thread('Do it.');
  await ended(one.client, one.chatId, 1, 60_000);
  expect(filesOf(one)).toEqual(['a.txt']);
});

test('what the agent of a watch leaves running ends with its turn, and it is told so', async () => {
  const one = await begun();
  works(async (input, events) => {
    await asCommand(input, events, 'echo better > a.txt; sleep 90 > /dev/null 2>&1 < /dev/null & echo $! > pid.txt');
    await answers(input, {});
  });
  thread('Do it.');
  await ended(one.client, one.chatId);
  expect(turns[0]!.about).toContain('What you leave running in the background is ended when your turn ends.');
  expect(identify(Number(there('pid.txt')))).toBeNull();
  expect(one.client.chat(one.chatId)).not.toHaveProperty('programs');
});
