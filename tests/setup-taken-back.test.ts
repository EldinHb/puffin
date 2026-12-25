import { existsSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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

const commitOfUser = () => {
  write('c.txt', 'of the user\n');
  git('add', 'c.txt');
  git('commit', '-qm', 'mine');
};
/** What the user does to the commit that Accept made. */
const REWRITES = {
  amend: () => git('commit', '-q', '--amend', '-m', 'in my own words'),
  squash: () => {
    commitOfUser();
    git('reset', '-q', '--soft', 'HEAD~2');
    git('commit', '-qm', 'one commit of both');
  },
  rebase: () => {
    const accepted = git('rev-parse', 'HEAD');
    git('reset', '-q', '--hard', 'HEAD~1');
    commitOfUser();
    git('cherry-pick', accepted);
  },
};

test.each((['amend', 'squash', 'rebase'] as const).flatMap((how) => [[how, 'an Accept'], [how, 'an update']] as const))('it is on the card after %s of the accepted commit and %s', async (how, next) => {
  const begun = await added();
  REWRITES[how]();
  if (how === 'amend') commitOfUser();
  await begun.say('echo more > more.txt');
  await begun.client.ask('solveConflict', naming(result(begun)));
  // The copy stands on the branch of the user now, and the commit that Accept made is on no branch.
  await eventually(() => expect(inCopy(begun, 'c.txt')).toBe('of the user\n'));
  if (next === 'an Accept') expect(await accept(begun)).toMatchObject({ ok: true });
  await begun.say(TAKES_BACK);
  expect(now(begun)).toEqual([...(next === 'an Accept' ? [] : ['added more.txt']), ...TAKEN]);
  expect(result(begun).repositories[0]!.notes).toBeUndefined();
});

test('it is on the card after newer commits of someone else in the file, and stays after the next ones', async () => {
  const begun = await begin('echo 1 > n.txt', { setup: SETUP });
  write('a.txt', 'of the user\n');
  git('commit', '-qam', 'mine');
  await begun.client.ask('solveConflict', naming(result(begun)));
  await eventually(() => expect(inCopy(begun, 'a.txt')).toBe('of the user\n'));
  await begun.say("printf 'one\\ntwo\\nthree\\nfour\\nfive\\nsetup\\n' > a.txt");
  expect([now(begun), inCopy(begun, 'a.txt')]).toEqual([['added n.txt', 'changed a.txt'], SET_UP]);
  expect(result(begun).repositories[0]!.notes).toBeUndefined();
  commitOfUser();
  await begun.client.ask('solveConflict', naming(result(begun)));
  await eventually(() => expect(inCopy(begun, 'c.txt')).toBe('of the user\n'));
  expect(inCopy(begun, 'a.txt')).toBe(SET_UP);
  await eventually(() => expect(now(begun)).toEqual(['added n.txt', 'changed a.txt']));

  // Also in a copy that is made again on those commits, where the setup runs again.
  rmSync(copiesRoot, { recursive: true, force: true });
  await begun.say('echo 2 > m.txt');
  expect([now(begun), inCopy(begun, 'a.txt')]).toEqual([['added m.txt', 'added n.txt', 'changed a.txt'], SET_UP]);
  expect(await accept(begun)).toMatchObject({ ok: true });
  expect(git('show', 'main:a.txt')).toBe(SET_UP.trim());
});

test.each([SETUP, undefined])('a link into the project that comes in with newer commits is no work of the agent, also in a copy that is made again (setup: %s)', async (setup) => {
  const begun = await begin('echo 1 > n.txt', { setup });
  symlinkSync(join(project, 'a.txt'), join(project, 'link'));
  git('add', 'link');
  git('commit', '-qm', 'a link');
  await begun.client.ask('solveConflict', naming(result(begun)));
  await eventually(() => expect(existsSync(join(copy(begun).folder, 'link'))).toBe(true));
  await begun.say('echo 2 > m.txt');
  expect(now(begun)).toEqual(['added m.txt', 'added n.txt']);
  rmSync(copiesRoot, { recursive: true, force: true });
  await begun.say('echo 3 > o.txt');
  expect(now(begun)).toEqual(['added m.txt', 'added n.txt', 'added o.txt']);

  // It leads elsewhere in newer commits again.
  rmSync(join(project, 'link'));
  symlinkSync(join(project, 'b.txt'), join(project, 'link'));
  git('commit', '-qam', 'another link');
  await begun.client.ask('solveConflict', naming(result(begun)));
  await eventually(() => expect(now(begun)).toEqual(['added m.txt', 'added n.txt', 'added o.txt']));
  expect(await accept(begun)).toMatchObject({ ok: true });
  expect(git('show', 'main:link')).toBe(join(project, 'b.txt'));
});

test('when the user took the accepted commit away, what the setup did is no work of the agent again', async () => {
  const begun = await added();
  git('reset', '-q', '--hard', 'HEAD~1');
  commitOfUser();
  await begun.say('echo more > more.txt');
  await begun.client.ask('solveConflict', naming(result(begun)));
  await eventually(() => expect(inCopy(begun, 'c.txt')).toBe('of the user\n'));
  await begun.say(TAKES_BACK);
  expect(now(begun)).toEqual(['added more.txt']);
});

test('the card names the files of the project that it leaves out because only the setup changed them', async () => {
  const begun = await begin('echo 1 > n.txt', { setup: SETUP });
  const notes = () => result(begun).repositories[0]!.notes;
  expect([now(begun), notes()]).toEqual([['added n.txt'], ['Left out, because only the setup changed it: a.txt.']]);
  expect(await accept(begun)).toMatchObject({ ok: true });

  // When the agent changes it too, the whole file goes in, and the card says so.
  await begun.say('echo package >> a.txt');
  expect([now(begun), notes()]).toEqual([['changed a.txt'], ['With what the setup changed in it, because the agent changed it too: a.txt.']]);
  expect(await accept(begun)).toMatchObject({ ok: true });
  expect(git('show', 'main:a.txt')).toBe(`${SET_UP}package`);

  // That is in the project now, so it is not said again.
  await begun.say('echo another >> a.txt');
  expect([now(begun), notes()]).toEqual([['changed a.txt'], undefined]);
});

test('it names a few of many, and counts the others', async () => {
  for (const name of ['p1', 'p2', 'p3', 'p4', 'p5']) write(name, 'of the user\n');
  git('add', '.');
  git('commit', '-qm', 'more files');
  const begun = await begin('echo 1 > n.txt', { setup: 'for f in p*; do echo setup >> $f; done' });
  expect(result(begun).repositories[0]!.notes).toEqual(['Left out, because only the setup changed them: p1, p2, p3 and 2 more.']);
});

test.each([
  { name: 'renames the file', does: 'echo package >> a.txt; mv a.txt c.txt', files: ['added c.txt', 'deleted a.txt'], notes: ['With what the setup changed, because the agent made it from a file that the setup had changed: c.txt.'] },
  { name: 'copies the file', does: 'cp a.txt c.txt', files: ['added c.txt'], notes: ['Left out, because only the setup changed it: a.txt.', 'With what the setup changed, because the agent made it from a file that the setup had changed: c.txt.'] },
  { name: 'takes the line of the setup out and changes another', does: "sed -i '' '/setup/d; s/two/2/' a.txt", files: ['changed a.txt'], notes: [] },
  { name: 'makes a copy without the line of the setup', does: 'grep -v setup a.txt > c.txt', files: ['added c.txt'], notes: ['Left out, because only the setup changed it: a.txt.'] },
  { name: 'writes in the line of the setup', does: "printf 'one\ntwo\nthree\nfour\nfive\n  setup\npackage\n' > a.txt", files: ['changed a.txt'], notes: ['With what the setup changed in it, because the agent changed it too: a.txt.'] },
])('the card says where the work of the setup went when the agent $name', async ({ does, files, notes }) => {
  const begun = await begin(does, { setup: SETUP });
  expect([now(begun)!.sort(), result(begun).repositories.flatMap((one) => one.notes ?? [])]).toEqual([files, notes]);
});

test('the card also says it for a setup that only takes lines away or lets a file run, and for a line without an end', async () => {
  const notes = async (setup: string, does: string) => result(await begin(does, { setup })).repositories.flatMap((one) => one.notes ?? []);
  const said = ['With what the setup changed in it, because the agent changed it too: a.txt.'];
  expect(await notes("sed -i '' /three/d a.txt", 'echo package >> a.txt')).toEqual(said);
  expect(await notes("sed -i '' /three/d a.txt", "printf 'one\ntwo\nthree\n' > a.txt")).toEqual([]);
  expect(await notes('chmod +x a.txt', 'echo package >> a.txt')).toEqual(said);
  expect(await notes('printf setup >> a.txt', 'echo package >> a.txt')).toEqual(said);
});
