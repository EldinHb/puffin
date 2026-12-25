import { chmodSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { eventually, naming } from './engine-client.ts';
import { accept, begin, copy, filesIn, git, gitIn, project, restart, result, settled, write, type Begun } from './worktree-client.ts';

// Puffin could not look at what a turn changed, or not at all of it. Then it says so, and nothing older is accepted in its place.

const NOT_SEEN = { code: 'outdated', message: expect.stringContaining('newer work') as unknown };
const steps = ({ client, chatId }: Begun) => client.chat(chatId).items.flatMap((item) => (item.kind === 'step' ? [`${item.title}. ${item.about ?? ''}`] : []));
const lastTurn = ({ client, chatId }: Begun) => client.chat(chatId).turns.at(-1)!;
const inCopy = (begun: Begun, path: string) => join(copy(begun).folder, path);

/** The older result cannot be taken for all of the work, and Accept takes nothing. */
async function expectIncomplete(begun: Begun, ...files: string[]) {
  expect(result(begun)).toMatchObject({ state: 'open', problem: NOT_SEEN });
  expect(filesIn(begun)).toEqual(files);
  const before = git('rev-parse', 'main');
  expect(await accept(begun)).toMatchObject({ ok: false, problem: NOT_SEEN });
  expect(git('rev-parse', 'main')).toBe(before);
}

async function stopDuring(begun: Begun, text: string, file: string) {
  await begun.client.ask('sendMessage', { chatId: begun.chatId, text: `${text}; sleep 60` });
  await eventually(() => expect(existsSync(inCopy(begun, file))).toBe(true));
  await begun.client.ask('stopTurn', { chatId: begun.chatId });
  await settled(begun.client, begun.chatId, begun.client.chat(begun.chatId).turns.length);
}

const UNREADABLE = 'echo two > two.txt; echo no > no.txt; chmod 000 no.txt';

test('a turn that was stopped, and that Puffin could not look at, says both', async () => {
  const begun = await begin('echo one > one.txt');
  await stopDuring(begun, `${UNREADABLE}; echo x > last.txt`, 'last.txt');
  expect(lastTurn(begun)).toMatchObject({ state: 'stopped', stoppedBy: 'user', problem: { message: expect.stringContaining('could not look at what changed') as unknown } });
  expect(steps(begun).at(-1)).toContain('could not look at what changed');
  await expectIncomplete(begun, 'added one.txt');
  chmodSync(inCopy(begun, 'no.txt'), 0o644);
  await begun.client.ask('lookAgain', naming(result(begun)));
  expect(result(begun)).toMatchObject({ state: 'open', problem: null });
  expect(filesIn(begun)).toEqual(['added last.txt', 'added no.txt', 'added one.txt', 'added two.txt']);
  expect(await accept(begun)).toMatchObject({ ok: true });
});

test('the same at the spending limit, and after the engine went down', async () => {
  let begun = await begin('echo one > one.txt');
  await begun.client.ask('updateChat', { chatId: begun.chatId, limit: 5 });
  await begun.say(`: spend; ${UNREADABLE}`);
  expect(lastTurn(begun)).toMatchObject({ state: 'stopped', stoppedBy: 'limit' });
  expect(steps(begun).at(-1)).toContain('could not look at what changed');
  await expectIncomplete(begun, 'added one.txt');
  chmodSync(inCopy(begun, 'no.txt'), 0o644);
  await begun.client.ask('updateChat', { chatId: begun.chatId, limit: null });
  await begun.client.ask('lookAgain', naming(result(begun)));
  expect(result(begun).problem).toBeNull();

  await begun.client.ask('sendMessage', { chatId: begun.chatId, text: 'echo x > x.txt; chmod 000 no.txt; echo x > last.txt; sleep 60' });
  await eventually(() => expect(existsSync(inCopy(begun, 'last.txt'))).toBe(true));
  begun = await restart(begun.chatId);
  await eventually(() => expect(steps(begun).at(-1)).toContain('could not look at what changed'));
  expect(lastTurn(begun)).toMatchObject({ state: 'stopped', stoppedBy: 'engine' });
  await eventually(async () => expect(await accept(begun)).not.toMatchObject({ problem: { code: 'busy' } })); // It was still looking.
  await expectIncomplete(begun, 'added no.txt', 'added one.txt', 'added two.txt');
});

test('it stays so until Puffin could look, also after a restart, a rewind and its undo, and the button on the card is enough', async () => {
  let begun = await begin('echo one > one.txt');
  await begun.say(UNREADABLE);
  expect(lastTurn(begun)).toMatchObject({ state: 'failed' });
  await expectIncomplete(begun, 'added one.txt');
  // Looking fails again.
  expect(await begun.client.request('solveConflict', naming(result(begun)))).toMatchObject({ ok: false });
  begun = await restart(begun.chatId);
  await expectIncomplete(begun, 'added one.txt');
  chmodSync(inCopy(begun, 'no.txt'), 0o644);
  const { turns } = begun.client.chat(begun.chatId);
  await begun.client.ask('rewind', { chatId: begun.chatId, turnId: lastTurn(begun).id });
  expect(result(begun)).toMatchObject({ state: 'open', problem: null });
  await begun.client.ask('undoRewind', { chatId: begun.chatId });
  await expectIncomplete(begun, 'added one.txt');
  await begun.client.ask('solveConflict', naming(result(begun)));
  expect(begun.client.chat(begun.chatId).turns).toHaveLength(turns.length);
  expect(result(begun)).toMatchObject({ state: 'open', problem: null });
  expect(filesIn(begun)).toEqual(['added no.txt', 'added one.txt', 'added two.txt']);
});

test('the next turn that Puffin can look at makes it whole, also when nothing is different then', async () => {
  const begun = await begin('echo one > one.txt');
  await begun.say(UNREADABLE);
  chmodSync(inCopy(begun, 'no.txt'), 0o644);
  await begun.say('rm no.txt two.txt');
  expect(result(begun)).toMatchObject({ state: 'open', problem: null });
  expect(filesIn(begun)).toEqual(['added one.txt']);
  expect(await accept(begun)).toMatchObject({ ok: true });
});

test('a new folder that cannot be read is not left out without a word', async () => {
  const begun = await begin('echo one > one.txt');
  await begun.say('mkdir -p new/in; echo x > new/in/x.txt; chmod 000 new/in');
  expect(lastTurn(begun)).toMatchObject({ state: 'failed', problem: { message: expect.stringContaining('could not look at what changed') as unknown } });
  await expectIncomplete(begun, 'added one.txt');
  chmodSync(inCopy(begun, 'new/in'), 0o755);
  await begun.client.ask('lookAgain', naming(result(begun)));
  expect(filesIn(begun)).toEqual(['added new/in/x.txt', 'added one.txt']);
});

test('a folder that git ignores may be closed', async () => {
  const begun = await begin('mkdir node_modules; chmod 000 node_modules; echo one > one.txt');
  expect(filesIn(begun)).toEqual(['added one.txt']);
  chmodSync(inCopy(begun, 'node_modules'), 0o755);
});

test('a check that fails for another reason leaves the repository of the copy alone', async () => {
  const begun = await begin('git switch -qc side; echo s > s.txt; git add .; git commit -qm side; git switch -q -; echo one > one.txt');
  const own = join(copy(begun).top, '.git');
  const config = readFileSync(join(own, 'config'), 'utf8');
  await begun.say('echo two > two.txt; chmod 000 .git/config');
  expect(lastTurn(begun).state).toBe('failed');
  chmodSync(join(own, 'config'), 0o644);
  expect(readFileSync(join(own, 'config'), 'utf8')).toBe(config);
  await begun.say('echo three > three.txt');
  expect(gitIn(copy(begun).top, 'log', '-1', '--format=%s', 'side')).toBe('side');
  expect(filesIn(begun)).toContain('added three.txt');
  expect(steps(begun).join()).not.toContain('was broken');
});

for (const [how, harm] of Object.entries({ 'no HEAD': 'rm .git/HEAD', 'settings that git cannot read': "echo '[x' >> .git/config", 'an object that is gone': 'rm -rf .git/objects/*' })) {
  test(`a repository that really is broken (${how}) gets a new one, and the chat says so`, async () => {
    write('c.txt', 'c\n');
    git('add', '.');
    git('commit', '-qm', 'c');
    const begun = await begin(`echo one > one.txt; ${harm}`);
    expect(filesIn(begun)).toEqual(['added one.txt']);
    const said = steps(begun).filter((one) => one.includes('was broken'));
    expect(said).toHaveLength(1);
    const place = /“([^”]+)”/.exec(said[0]!)![1]!;
    expect(readdirSync(place)).toContain('refs');
    expect(await accept(begun)).toMatchObject({ ok: true });
    expect(readFileSync(join(project, 'one.txt'), 'utf8')).toBe('one\n');
  });
}
