import { rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { eventually, naming } from './engine-client.ts';
import { accept, begin, copiesRoot, copy, filesIn, git, project, read, result, write, type Begun } from './worktree-client.ts';

// The setup changes a file of the project and makes one, as `npm install` does with a lock file. The agent
// changes both, that is accepted, and then it takes that back: both are again exactly as the setup made them.

const SETUP = 'echo setup >> a.txt; echo setup > made.txt';
const ADDS = 'echo package >> a.txt; echo package >> made.txt; echo 1 > list.txt';
const TAKES_BACK = "sed -i '' /package/d a.txt made.txt; rm -f list.txt";
/** `a.txt` after the setup. */
const SET_UP = 'one\ntwo\nthree\nfour\nfive\nsetup\n';
const TAKEN = ['changed a.txt', 'changed made.txt', 'deleted list.txt'];

const inCopy = (begun: Begun, path: string) => read(path, copy(begun).folder);
const now = (begun: Begun) => (result(begun).state === 'open' ? filesIn(begun)?.sort() : []);

async function added(newBranch?: string) {
  const begun = await begin(ADDS, { setup: SETUP });
  expect(now(begun)).toEqual(['added list.txt', 'added made.txt', 'changed a.txt']);
  expect(await accept(begun, newBranch ? { newBranch } : {})).toMatchObject({ ok: true });
  return begun;
}

test.each([undefined, 'its-own'])('what the agent takes back wholly is on the card, and Accept brings all of it (on a new branch: %s)', async (newBranch) => {
  const begun = await added(newBranch);
  await begun.say(TAKES_BACK);
  expect(now(begun)).toEqual(TAKEN);
  expect(await accept(begun)).toMatchObject({ ok: true });
  const branch = newBranch ?? 'main';
  expect([git('show', `${branch}:a.txt`), git('show', `${branch}:made.txt`)]).toEqual([SET_UP.trim(), 'setup']);
  await begun.say('echo more > more.txt');
  expect(now(begun)).toEqual(['added more.txt']);
});

test('what it takes back partly is on the card too', async () => {
  const begun = await added();
  await begun.say("sed -i '' s/package/other/ a.txt; sed -i '' /package/d made.txt");
  expect(now(begun)).toEqual(['changed a.txt', 'changed made.txt']);
});

test('it stays taken back when newer commits come in, also when the accepted commit was amended', async () => {
  const begun = await added();
  git('commit', '-q', '--amend', '-m', 'in my own words');
  await begun.say(TAKES_BACK);
  expect(now(begun)).toEqual(expect.arrayContaining(['changed a.txt']));
  write('c.txt', 'of the user\n');
  git('add', 'c.txt');
  git('commit', '-qm', 'mine');
  await begun.client.ask('solveConflict', naming(result(begun)));
  await eventually(() => expect(inCopy(begun, 'c.txt')).toBe('of the user\n'));
  expect([inCopy(begun, 'a.txt'), inCopy(begun, 'made.txt')]).toEqual([SET_UP, 'setup\n']);
});

test('newer commits of the user in the same file still win from the setup alone', async () => {
  const begun = await begin('echo 1 > n.txt', { setup: SETUP });
  expect(await accept(begun)).toMatchObject({ ok: true });
  write('a.txt', 'of the user\n');
  git('commit', '-qam', 'mine');
  await begun.say('echo 2 > m.txt');
  expect(now(begun)).toEqual(['added m.txt']);
  await begun.client.ask('solveConflict', naming(result(begun)));
  await eventually(() => expect(inCopy(begun, 'a.txt')).toBe('of the user\n'));
  await eventually(() => expect(now(begun)).toEqual(['added m.txt']));
});

test('the same after a rewind: to after the Accept, and to before it', async () => {
  const begun = await added();
  const { client, chatId, say } = begun;
  const rewindTo = (turn: number) => client.ask('rewind', { chatId, turnId: client.chat(chatId).turns[turn]!.id });
  await say('echo more > more.txt');
  await say(TAKES_BACK);
  expect(now(begun)).toEqual(['added more.txt', ...TAKEN]);
  await rewindTo(2);
  expect(now(begun)).toEqual(['added more.txt']);
  await say(TAKES_BACK);
  expect(now(begun)).toEqual(['added more.txt', ...TAKEN]);
  await rewindTo(1);

  // Before the Accept nothing of it is in the copy, and what the setup did is again no work of the agent.
  await rewindTo(0);
  await say('echo other > other.txt');
  expect(now(begun)).toEqual(['added other.txt']);
  await client.ask('solveConflict', naming(result(begun)));
  await eventually(() => expect(inCopy(begun, 'a.txt')).toBe(`${SET_UP}package\n`));
  await eventually(() => expect(now(begun)).toEqual(['added other.txt']));
  await say(TAKES_BACK);
  expect(now(begun)).toEqual(['added other.txt', ...TAKEN]);
});

test('what is taken back between the result and its Accept is on the next card', async () => {
  const begun = await begin(ADDS, { setup: SETUP });
  writeFileSync(join(copy(begun).folder, 'a.txt'), SET_UP);
  write('c.txt', 'of the user\n');
  git('add', 'c.txt');
  git('commit', '-qm', 'mine');
  expect(await accept(begun)).toMatchObject({ ok: true });
  await eventually(() => expect([inCopy(begun, 'c.txt'), inCopy(begun, 'a.txt')]).toEqual(['of the user\n', SET_UP]));
  await begun.say('echo more > more.txt');
  expect(now(begun)).toEqual(['added more.txt', 'changed a.txt']);
});

test.each([true, false])('a copy that is made again has the work of the agent and what the setup changed (with a link into the project: %s)', async (hasLink) => {
  if (hasLink) {
    symlinkSync(join(project, 'a.txt'), join(project, 'link'));
    git('add', 'link');
    git('commit', '-qm', 'a link');
  }
  const begun = await begin('echo 1 > n.txt', { setup: SETUP });
  rmSync(copiesRoot, { recursive: true, force: true });
  await begun.say('echo 2 > m.txt');
  expect([now(begun), inCopy(begun, 'n.txt'), inCopy(begun, 'a.txt'), inCopy(begun, 'made.txt')]).toEqual([['added m.txt', 'added n.txt'], '1\n', SET_UP, 'setup\n']);

  // Newer commits of the user in the same file stay.
  expect(await accept(begun)).toMatchObject({ ok: true });
  write('a.txt', 'of the user\n');
  git('commit', '-qam', 'mine');
  await begun.say('echo 3 > o.txt');
  await begun.client.ask('solveConflict', naming(result(begun)));
  await eventually(() => expect(inCopy(begun, 'a.txt')).toBe('of the user\n'));
  await eventually(() => expect(now(begun)).toEqual(['added o.txt']));
  rmSync(copiesRoot, { recursive: true, force: true });
  await begun.say('echo 4 > p.txt');
  expect([now(begun), inCopy(begun, 'a.txt')]).toEqual([['added o.txt', 'added p.txt'], 'of the user\n']);
});
