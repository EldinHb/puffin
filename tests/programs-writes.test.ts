import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { identify } from '../src/engine/leftovers.ts';
import { asCommand } from './as-command.ts';
import { agentThat, eventually, start, stop } from './engine-client.ts';
import { accept, begin, copiesOf, copy, filesIn, git, home, read, result, results, type Begun } from './worktree-client.ts';

// A program that the agent left running writes in the copy between turns, such as a formatter or a server with a cache.

const agent = agentThat(async (input, events) => {
  events.session('talk');
  await asCommand(input, events, input.prompt!);
});

beforeEach(async () => {
  stop();
  await start(0, agent, undefined, (store, queue) => copiesOf(store, queue), []);
  writeFileSync(join(home, 'writer.cjs'), `
    const fs = require('fs');
    let count = 0;
    setInterval(() => { count++; fs.writeFileSync('cache.txt', 'x'.repeat(count)); fs.writeFileSync('a.txt', 'formatted ' + count + '\\n'); }, Number(process.argv[2]));
    setTimeout(() => process.exit(), 100000);
  `);
});
let begun: Begun | undefined;
afterEach(async () => {
  await begun?.client.ask('stopPrograms', { chatId: begun.chatId });
  begun = undefined;
});
const COMMAND = /node \S*writer\.cjs \d+/;
const writing = async (every: number) => (begun = await begin(`echo mine > mine.txt; node ${home}/writer.cjs ${every} > /dev/null 2>&1 < /dev/null &`));
const programs = ({ client, chatId }: Begun) => client.chat(chatId).programs ?? [];
const notes = (one: Begun) => result(one).repositories[0]!.notes ?? [];

test('one that writes all the time holds up no turn and no Accept, and the card says that it runs', async () => {
  const one = await writing(15);
  expect(programs(one)).toHaveLength(1);
  expect(filesIn(one)).toEqual(['changed a.txt', 'added cache.txt', 'added mine.txt']);
  expect(notes(one)).toEqual([expect.stringMatching(new RegExp(`^Still running in the copy: “${COMMAND.source}”\\. What changes there after this is not in this result\\. It comes with the next one\\.$`))]);
  await one.say('echo two > two.txt');
  expect(notes(one)).toEqual(['These files changed after the turn before, while a program of the agent was running: a.txt, cache.txt.', expect.stringMatching(/^Still running/)]);
  const card = result(one);
  expect(await accept(one)).toMatchObject({ ok: true });
  expect(results(one).find(({ id }) => id === card.id)).toMatchObject({ state: 'accepted', problem: null });
  // Exactly what the card had, and nothing of what came after it.
  expect(git('status', '--porcelain')).toBe('');
  expect(read('two.txt') + read('mine.txt')).toBe('two\nmine\n');
  expect(git('show', '--stat', '--format=', 'HEAD')).toContain('cache.txt');
  // It goes on, and what it writes now comes with the next card.
  expect(programs(one)).toHaveLength(1);
  await one.say('echo three > three.txt');
  expect(filesIn(one)).toEqual(['changed a.txt', 'changed cache.txt', 'added three.txt']);
});

test('what it changes between two turns is on the next card, which says so, and a rewind keeps it aside', async () => {
  const one = await writing(400);
  expect(notes(one)).toEqual([]);
  await sleep(1000);
  await one.say('echo two > two.txt');
  expect(filesIn(one)).toEqual(['changed a.txt', 'added cache.txt', 'added mine.txt', 'added two.txt']);
  expect(notes(one)).toEqual(['These files changed after the turn before, while a program of the agent was running: a.txt, cache.txt.']);
  await sleep(1000);
  await one.client.ask('rewind', { chatId: one.chatId, turnId: one.client.chat(one.chatId).turns[1]!.id });
  const said = () => one.client.chat(one.chatId).items.flatMap((item) => (item.kind === 'step' && item.title === 'Keep files that were changed by hand' ? [item.about] : []));
  await eventually(() => expect(said()).toContainEqual(expect.stringMatching(new RegExp(`^“${COMMAND.source}”, which still runs there, or someone else changed them in the copy before this rewind\\.`))));
  expect(existsSync(join(copy(one).folder, 'two.txt'))).toBe(false);
  expect(programs(one)).toHaveLength(1);
});

test('they end when the copy that they run in is made again, and the chat says so', async () => {
  const one = await writing(400);
  const [program] = programs(one);
  rmSync(copy(one).folder, { recursive: true, force: true, maxRetries: 10 });
  await one.say('echo two > two.txt');
  expect(identify(Number(program!.id.split('-')[0]))).toBeNull();
  expect(one.client.chat(one.chatId)).not.toHaveProperty('programs');
  expect(one.client.chat(one.chatId).items).toContainEqual(expect.objectContaining({ title: 'Stopped a program', detail: program!.command, about: 'Puffin stopped this because the copy that it ran in is made again.' }));
});

test('one that writes nothing is no reason for a note', async () => {
  begun = await begin('echo mine > mine.txt; sleep 90 > /dev/null 2>&1 < /dev/null &');
  expect(programs(begun)).toMatchObject([{ command: 'sleep 90', ports: [] }]);
  expect(notes(begun)).toEqual([]);
  await begun.say('echo two > two.txt');
  expect(notes(begun)).toEqual([]);
});
