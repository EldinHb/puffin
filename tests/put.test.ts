import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vitest';
import { GitError } from '../src/engine/git.ts';
import { folder, naming, stop } from './engine-client.ts';
import { accept, begin, copiesOf, copy, filesIn, git, problemOf, read, restart, result, setCopies, startReal, type Begun } from './worktree-client.ts';

// The chat was changed, and Puffin cannot put the files in its copy. Nobody works in the wrong files, and what is in them is not laid over later work.

const UNPUT = { code: 'outdated', message: expect.stringContaining('could not put its files in place') as unknown };
const inCopy = (begun: Begun, path: string) => join(copy(begun).folder, path);
const lastTurn = ({ client, chatId }: Begun) => client.chat(chatId).turns.at(-1)!;
const rewind = (begun: Begun) => begun.client.request('rewind', { chatId: begun.chatId, turnId: lastTurn(begun).id });

/** An engine that cannot put files in a copy while this is so. */
async function startWithout() {
  const state = { isBroken: false, tries: 0 };
  const make = copiesOf;
  setCopies((store) => {
    const copies = make(store);
    const inside = copies as unknown as { putAll: (job: unknown) => Promise<unknown> };
    const putAll = inside.putAll.bind(copies);
    inside.putAll = (job) => {
      state.tries += 1;
      return state.isBroken ? Promise.reject(new GitError('read-tree', 128, 'fatal: something holds the files')) : putAll(job);
    };
    return copies;
  });
  stop();
  await startReal();
  return state;
}

test('after a rewind the card says so, nobody works there, and the next message does it first', async () => {
  const state = await startWithout();
  const begun = await begin('echo one > one.txt');
  await begun.say('echo two > two.txt');
  state.isBroken = true;
  expect(await rewind(begun)).toMatchObject({ ok: true });
  expect(state.tries).toBe(2);
  expect(begun.client.chat(begun.chatId).turns).toHaveLength(1);
  expect(result(begun)).toMatchObject({ state: 'open', problem: UNPUT });
  const main = git('rev-parse', 'main');
  expect(await accept(begun)).toMatchObject({ ok: false, problem: UNPUT });
  expect(git('rev-parse', 'main')).toBe(main);

  await begun.say('touch wrong.txt');
  expect(problemOf(begun)).toMatchObject({ message: expect.stringContaining('the agent did not begin.') as unknown });
  expect(result(begun).problem).toMatchObject(UNPUT);

  // What someone does in the copy until then is not lost.
  writeFileSync(inCopy(begun, 'mine.txt'), 'by hand\n');
  writeFileSync(inCopy(begun, 'one.txt'), 'by hand too\n');
  state.isBroken = false;
  await begun.say('echo three > three.txt');
  expect(result(begun)).toMatchObject({ state: 'open', problem: null });
  expect(filesIn(begun)).toEqual(['added one.txt', 'added three.txt', 'added wrong.txt']); // The agent gets both messages.
  expect(readFileSync(inCopy(begun, 'one.txt'), 'utf8')).toBe('one\n');
  const { kept } = await begun.client.ask('listKept', {});
  const place = kept.find(({ kind }) => kind === 'brought-back')!.place;
  expect(['mine.txt', 'one.txt'].map((file) => readFileSync(join(place, file), 'utf8'))).toEqual(['by hand\n', 'by hand too\n']);
  const said = begun.client.chat(begun.chatId).items.flatMap((item) => (item.kind === 'step' && item.title.startsWith('Keep files') ? [item.about] : []));
  expect(said).toEqual([expect.stringContaining(`mine.txt is in “${join(place, 'mine.txt')}”, one.txt is in “${join(place, 'one.txt')}”`)]);
  expect(await accept(begun)).toMatchObject({ ok: true });
});

test('the button on the card tries it again', async () => {
  const state = await startWithout();
  const begun = await begin('echo one > one.txt');
  await begun.say('echo two > two.txt');
  state.isBroken = true;
  await rewind(begun);
  expect(await begun.client.request('solveConflict', naming(result(begun)))).toMatchObject({ ok: false });
  expect(result(begun).problem).toMatchObject(UNPUT);
  state.isBroken = false;
  expect(await begun.client.request('solveConflict', naming(result(begun)))).toMatchObject({ ok: true });
  expect([result(begun).problem, filesIn(begun)]).toEqual([null, ['added one.txt']]);
});

test('after throwing away there is no card for it, so the chat says it, once', async () => {
  const state = await startWithout();
  let begun = await begin('echo one > one.txt');
  state.isBroken = true;
  await begun.client.ask('throwAwayResult', naming(result(begun)));
  const said = () => begun.client.chat(begun.chatId).items.filter((item) => item.kind === 'step' && item.about?.includes('could not put the files in the copy'));
  expect([result(begun).state, said().length]).toEqual(['thrown-away', 1]);
  begun = await restart(begun.chatId);
  expect(said()).toHaveLength(1);
  state.isBroken = false;
  begun = await restart(begun.chatId);
  expect(lastTurn(begun).isUnseen).toBe(false);
  await begun.say('ls > list.txt');
  expect(filesIn(begun)).toEqual(['added list.txt']);
  expect(readFileSync(inCopy(begun, 'list.txt'), 'utf8')).not.toContain('one.txt');
});

test('a copy that did not follow an Accept does so before the next work, and never over it', async () => {
  const state = await startWithout();
  let begun = await begin('echo one > one.txt');
  state.isBroken = true;
  expect(await accept(begun)).toMatchObject({ ok: true });
  state.isBroken = false;
  await begun.say('echo two > two.txt');
  begun = await restart(begun.chatId);
  expect(readFileSync(inCopy(begun, 'two.txt'), 'utf8')).toBe('two\n');
  expect(filesIn(begun)).toEqual(['added two.txt']);
  expect(await accept(begun)).toMatchObject({ ok: true });
  expect([read('one.txt'), read('two.txt')]).toEqual(['one\n', 'two\n']);
});

test('a second rewind that is refused leaves the first one as it was, with its undo', async () => {
  const begun = await begin('echo one > one.txt');
  await begun.say('echo two > two.txt');
  await rewind(begun);
  writeFileSync(inCopy(begun, 'no.txt'), 'by hand\n');
  chmodSync(inCopy(begun, 'no.txt'), 0);
  expect(await rewind(begun)).toMatchObject({ ok: false });
  expect(begun.client.chat(begun.chatId).turns).toHaveLength(1);
  chmodSync(inCopy(begun, 'no.txt'), 0o644);
  await begun.client.ask('undoRewind', { chatId: begun.chatId });
  expect(filesIn(begun)).toEqual(['added one.txt', 'added two.txt']);
});

test('a rewind of the very first message has no turn to say it in, so the answer says it', async () => {
  const state = await startWithout();
  const begun = await begin('echo one > one.txt');
  state.isBroken = true;
  expect(await rewind(begun)).toMatchObject({ ok: false, problem: { message: expect.stringContaining('The chat is rewound, but') as unknown } });
  expect([begun.client.chat(begun.chatId).turns.length, existsSync(inCopy(begun, 'one.txt'))]).toEqual([0, true]);
  state.isBroken = false;
  await begun.say('ls > list.txt');
  expect(filesIn(begun)).toEqual(['added list.txt']);
});

test('the files that a rewind replaces, changed by hand, are named in the chat', async () => {
  const begun = await begin('echo one > one.txt');
  await begun.say('echo two > two.txt');
  writeFileSync(inCopy(begun, 'one.txt'), 'by hand\n');
  expect(await rewind(begun)).toMatchObject({ ok: true });
  const said = begun.client.chat(begun.chatId).items.flatMap((item) => (item.kind === 'step' && item.title.startsWith('Keep files') ? [item.about] : []));
  expect(said).toEqual([expect.stringContaining('one.txt is in “')]);
});

test('what an engine of before decided for the copies, without a look, is on the card after the update', async () => {
  const state = await startWithout();
  let begun = await begin('echo one > one.txt');
  await begun.say('echo two > two.txt');
  const [before, last] = [begun.client.chat(begun.chatId), lastTurn(begun)];
  state.isBroken = true;
  await rewind(begun);
  stop();
  // That one stored the rest only after the copies were done.
  const db = new DatabaseSync(join(folder, 'puffin.db'));
  db.prepare(`delete from job where id = ?`).run(`look-${begun.chatId}`);
  db.prepare(`update turn set body = json_set(body, '$.removedAt', null) where id = ?`).run(last.id);
  db.prepare(`update chat set body = json_set(body, '$.rewoundAt', null) where id = ?`).run(begun.chatId);
  for (const item of before.items) db.prepare('update item set body = ? where id = ?').run(JSON.stringify(item), item.id);
  db.close();
  state.isBroken = false;
  await startReal();
  begun = await restart(begun.chatId);
  expect([begun.client.chat(begun.chatId).turns.length, existsSync(inCopy(begun, 'two.txt'))]).toEqual([2, false]);
  expect([result(begun).problem, filesIn(begun)]).toEqual([null, ['added one.txt']]);
});
