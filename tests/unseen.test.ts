import { chmodSync, existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import type { Finished } from '../src/engine/copies.ts';
import type { Store } from '../src/engine/store.ts';
import { eventually, naming, stop } from './engine-client.ts';
import { accept, begin, changesNothing, copiesOf, copy, filesIn, git, gitIn, project, restart, result, setCopies, settled, startReal, write, type Begun } from './worktree-client.ts';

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

test('it stays so until Puffin could look, also after a restart; undoing a rewind looks again', async () => {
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
  expect(begun.client.chat(begun.chatId).turns).toHaveLength(turns.length);
  expect(result(begun)).toMatchObject({ state: 'open', problem: null });
  expect(filesIn(begun)).toEqual(['added no.txt', 'added one.txt', 'added two.txt']);
});

/** A turn that could not be looked at, and one after it that was. */
async function seenLater(first = 'echo one > one.txt') {
  const begun = await begin(first);
  await begun.say(UNREADABLE);
  chmodSync(inCopy(begun, 'no.txt'), 0o644);
  await begun.say('echo three > three.txt');
  expect(result(begun).problem).toBeNull();
  return begun;
}
const WHOLE = ['added no.txt', 'added one.txt', 'added two.txt'];
const rewindLast = (begun: Begun) => begun.client.ask('rewind', { chatId: begun.chatId, turnId: lastTurn(begun).id });
/** The engine from now on, whose looks after something else than a turn go like this. */
async function startWith(look: (real: () => Promise<Finished>) => Promise<Finished>) {
  const make = copiesOf;
  setCopies((store) => {
    const copies = make(store);
    const finish = copies.finish.bind(copies);
    copies.finish = (chat, turn, by) => (by === 'engine' ? look(() => finish(chat, turn, by)) : finish(chat, turn, by));
    return copies;
  });
  stop();
  await startReal();
  return () => setCopies(make);
}

test('after a rewind, its undo and Bring back the card has what the copy has', async () => {
  const begun = await seenLater();
  await rewindLast(begun);
  expect(result(begun)).toMatchObject({ state: 'open', problem: null });
  expect(filesIn(begun)).toEqual(WHOLE);
  await begun.client.ask('undoRewind', { chatId: begun.chatId });
  expect(filesIn(begun)).toEqual(['added no.txt', 'added one.txt', 'added three.txt', 'added two.txt']);
  await rewindLast(begun);
  // What the user did by hand is in the copy too, and comes back with it.
  writeFileSync(inCopy(begun, 'mine.txt'), 'by hand\n');
  await begun.client.ask('throwAwayResult', naming(result(begun)));
  await begun.client.ask('bringBackResult', naming(result(begun)));
  expect(result(begun)).toMatchObject({ state: 'open', problem: null });
  expect(filesIn(begun)).toEqual(['added mine.txt', ...WHOLE]);
  expect(await accept(begun)).toMatchObject({ ok: true });
  expect(readFileSync(join(project, 'two.txt'), 'utf8')).toBe('two\n');
});

test('when that look fails, what was asked is done and the card says that it is not whole', async () => {
  let isBroken = true;
  await startWith((real) => (isBroken ? Promise.reject(new Error('no room')) : real()));
  const begun = await seenLater();
  expect(await rewindLast(begun)).toMatchObject({ text: 'echo three > three.txt' });
  expect(begun.client.chat(begun.chatId).turns).toHaveLength(2);
  await expectIncomplete(begun, 'added one.txt');
  await begun.client.ask('undoRewind', { chatId: begun.chatId });
  expect(begun.client.chat(begun.chatId).turns).toHaveLength(3);
  await expectIncomplete(begun, 'added no.txt', 'added one.txt', 'added three.txt', 'added two.txt');
  await rewindLast(begun);
  isBroken = false;
  await begun.client.ask('solveConflict', naming(result(begun)));
  expect([filesIn(begun), result(begun).problem]).toEqual([WHOLE, null]);
});

test('when the engine goes down before that look, the next one looks', async () => {
  let isAsked = false;
  const undo = await startWith(() => new Promise(() => (isAsked = true)));
  let begun = await seenLater();
  void begun.client.request('rewind', { chatId: begun.chatId, turnId: lastTurn(begun).id });
  await eventually(() => expect(isAsked).toBe(true));
  undo();
  begun = await restart(begun.chatId);
  await eventually(() => expect(filesIn(begun)).toEqual(WHOLE));
  expect(await accept(begun)).toMatchObject({ ok: true });
});

test('without a card for the work that is left after a rewind, the chat says so, and the next result has it', async () => {
  const begun = await begin('echo one > one.txt');
  expect(await accept(begun)).toMatchObject({ ok: true });
  await begun.say(UNREADABLE);
  chmodSync(inCopy(begun, 'no.txt'), 0o644);
  await begun.say('echo three > three.txt');
  const shown = () => begun.client.ask('loadDiff', { ...naming(begun.client.chat(begun.chatId).items.find((item) => item.kind === 'result')!), repositoryId: result(begun).repositories[0]!.repositoryId, path: 'one.txt' });
  const before = await shown();
  await rewindLast(begun);
  expect(result(begun).state).toBe('accepted');
  expect(await shown()).toEqual(before);
  expect(lastTurn(begun)).toMatchObject({ isUnseen: true, problem: { message: expect.stringContaining('could not look') as unknown } });
  await begun.say('true');
  expect(result(begun).state).toBe('open');
  expect(filesIn(begun)).toEqual(['added no.txt', 'added two.txt']);
  expect(await accept(begun)).toMatchObject({ ok: true });

  // Work of the user that the turn after it had in its card.
  writeFileSync(inCopy(begun, 'mine.txt'), 'by hand\n');
  await begun.say('echo four > four.txt');
  await rewindLast(begun);
  expect(steps(begun).at(-1)).toContain('no result shows');
  await begun.say('true');
  expect(filesIn(begun)).toEqual(['added mine.txt']);
});

test('a copy that is gone does not make its work disappear from the card', async () => {
  const begun = await begin('echo one > one.txt');
  await begun.say('echo two > two.txt');
  rmSync(copy(begun).top, { recursive: true });
  await begun.client.ask('lookAgain', naming(result(begun)));
  expect([result(begun).state, filesIn(begun)]).toEqual(['open', ['added one.txt', 'added two.txt']]);
  await rewindLast(begun);
  expect([result(begun).state, filesIn(begun)]).toEqual(['open', ['added one.txt']]);
  expect(await accept(begun)).toMatchObject({ ok: true });
  expect(readFileSync(join(project, 'one.txt'), 'utf8')).toBe('one\n');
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

test('a turn that never began does not hide that the one before it was not seen, and one look is enough for all', async () => {
  const begun = await begin('echo one > one.txt');
  await begun.say(UNREADABLE);
  // Its folder is away, so this one ends before it does anything.
  renameSync(project, `${project}-away`);
  await begun.client.ask('sendMessage', { chatId: begun.chatId, text: 'echo three > three.txt' });
  await settled(begun.client, begun.chatId, 3);
  renameSync(`${project}-away`, project);
  expect(lastTurn(begun)).toMatchObject({ state: 'failed', problem: { code: 'folder-missing' } });
  await expectIncomplete(begun, 'added one.txt');
  expect(await begun.client.request('solveConflict', naming(result(begun)))).toMatchObject({ ok: false }); // It still cannot look.
  await expectIncomplete(begun, 'added one.txt');
  chmodSync(inCopy(begun, 'no.txt'), 0o644);
  await expectIncomplete(begun, 'added one.txt'); // Nobody looked since then.
  await begun.client.ask('solveConflict', naming(result(begun)));
  expect(result(begun).problem).toBeNull();
  expect(filesIn(begun)).toEqual(['added no.txt', 'added one.txt', 'added two.txt']);
  expect(begun.client.chat(begun.chatId).turns.some(({ isUnseen }) => isUnseen)).toBe(false);
  expect(await accept(begun)).toMatchObject({ ok: true });
});

test('a look that fails marks the card, also when every turn was seen', async () => {
  const begun = await begin('echo one > one.txt');
  writeFileSync(inCopy(begun, 'mine.txt'), 'by hand\n');
  chmodSync(inCopy(begun, 'mine.txt'), 0);
  expect(await begun.client.request('lookAgain', naming(result(begun)))).toMatchObject({ ok: false, problem: { message: expect.stringContaining('could not read one of the files') as unknown } });
  await expectIncomplete(begun, 'added one.txt');
  chmodSync(inCopy(begun, 'mine.txt'), 0o644);
  await expectIncomplete(begun, 'added one.txt');
  await begun.client.ask('lookAgain', naming(result(begun)));
  expect(result(begun).problem).toBeNull();
  expect(filesIn(begun)).toEqual(['added mine.txt', 'added one.txt']);
});

test('with a closed folder every button says which one, and throwing away works', async () => {
  const begun = await begin('echo one > one.txt');
  await begun.say('mkdir -p "new/in here"; echo x > "new/in here/x.txt"; chmod 000 "new/in here"');
  const { client, chatId } = begun;
  const which = { ok: false, problem: { code: 'no-access', message: expect.stringContaining('“new/in here”') as unknown } };
  expect(lastTurn(begun).problem!.message).toContain('“new/in here”');
  for (const method of ['solveConflict', 'lookAgain'] as const) expect(await client.request(method, naming(result(begun)))).toMatchObject(which);
  expect(await client.request('rewind', { chatId, turnId: lastTurn(begun).id })).toMatchObject(which);

  await changesNothing(() => client.ask('throwAwayResult', naming(result(begun))));
  expect(result(begun).state).toBe('thrown-away');
  const said = steps(begun).at(-1)!;
  expect(said).toContain('“new/in here”');
  const place = /is in “([^”]+)”/.exec(said)![1]!;
  chmodSync(join(place, 'new/in here'), 0o755);
  expect(readFileSync(join(place, 'new/in here/x.txt'), 'utf8')).toBe('x\n');
  chmodSync(join(place, 'new/in here'), 0);
  // It is in the list, and can be deleted for good.
  const { kept } = await client.ask('listKept', {});
  const one = kept.find((kept) => kept.place === place)!;
  await client.ask('deleteKept', { ids: [one.id] });
  expect(existsSync(place)).toBe(false);

  await client.ask('bringBackResult', naming(result(begun)));
  expect(result(begun)).toMatchObject({ state: 'open', problem: null });
  expect(filesIn(begun)).toEqual(['added one.txt']);
  await begun.say('echo two > two.txt');
  expect(filesIn(begun)).toEqual(['added one.txt', 'added two.txt']);
  expect(await accept(begun)).toMatchObject({ ok: true });
});

test('after such a throwing away the next message begins with a clean copy', async () => {
  const begun = await begin('echo one > one.txt; mkdir ok');
  await begun.say('mkdir new; chmod 000 new; echo x > x.txt');
  await begun.client.ask('throwAwayResult', naming(result(begun)));
  chmodSync(join(/is in “([^”]+)”/.exec(steps(begun).at(-1)!)![1]!, 'new'), 0o755);
  await begun.say('echo two > two.txt');
  expect(filesIn(begun)).toEqual(['added two.txt']);
});

test('the rest of a result that was accepted in part is not accepted either, until there is a new one', async () => {
  let store!: Store;
  const make = copiesOf;
  setCopies((given) => make((store = given)));
  stop();
  await startReal();
  const begun = await begin('echo one > one.txt');
  store.putItem({ ...result(begun), state: 'partly-accepted', problem: { code: 'cannot-accept', message: 'Broken off.', fix: null } });
  await begun.say(UNREADABLE);
  expect(result(begun)).toMatchObject({ state: 'partly-accepted', problem: NOT_SEEN });
  const before = git('rev-parse', 'main');
  expect(await accept(begun)).toMatchObject({ ok: false, problem: { ...NOT_SEEN, fix: expect.stringContaining('Send a message') as unknown } });
  expect(git('rev-parse', 'main')).toBe(before);
  chmodSync(inCopy(begun, 'no.txt'), 0o644);
  await begun.say('true');
  expect(result(begun)).toMatchObject({ state: 'open', problem: null });
  expect(filesIn(begun)).toEqual(['added no.txt', 'added one.txt', 'added two.txt']);
  expect(await accept(begun)).toMatchObject({ ok: true });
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
  expect(lastTurn(begun)).toMatchObject({ state: 'failed', problem: { message: expect.stringContaining('could not read one of the files') as unknown } });
  chmodSync(join(own, 'config'), 0o644);
  expect(readFileSync(join(own, 'config'), 'utf8')).toBe(config);
  await begun.say('echo three > three.txt');
  expect(gitIn(copy(begun).top, 'log', '-1', '--format=%s', 'side')).toBe('side');
  expect(filesIn(begun)).toContain('added three.txt');
  expect(steps(begun).join()).not.toContain('was broken');
});

for (const [how, harm] of Object.entries({ 'no HEAD': 'rm .git/HEAD', 'packed refs with rubbish in them': 'echo rubbish > .git/packed-refs', 'settings that git cannot read': "echo '[x' >> .git/config", 'an object that is gone': 'rm -rf .git/objects/*' })) {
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
