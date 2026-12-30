import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { describe, expect } from 'vitest';
import { inParts } from './parts.ts';
import { ProblemError } from '../src/protocol/index.ts';
import { gitWith } from '../src/plugins/git/engine.ts';
import { eventually, stop, type TestClient } from './engine-client.ts';
import { again, answerCard, asked, asks, cards, commits, ended, fixes, github, paces, plugin, pull, repo, rounds, run, says, thread, turns, watched, works, written, type Watched } from './watch-client.ts';
import { home, write } from './worktree-client.ts';
import { wentOut } from './went-out.ts';

// In parts that run side by side: see parts.ts.
const { test } = inParts(3);

// Each step that others can see, and what can go wrong with it. Whatever happens: one push, one answer,
// one request to look again.
const STEPS = [
  ['the answer', /comments\/\d+\/replies/],
  ['solving', /^Resolve$/],
  ['the request', /requested_reviewers/],
  ['a look', /^Full$/],
] as const;
const hows = ['lost', 'away', 'the engine stops'] as const;

const once = async (client: Parameters<typeof ended>[0], chatId: string) => {
  await ended(client, chatId);
  await sleep(300);
  const { turns: all } = client.chat(chatId);
  for (const { turnId } of rounds(client, chatId)) expect(turnId).not.toBe(all[0]!.id); // That one began the watch.
  expect([commits(), written().length, pull.threads![0]!.comments.length, pull.requests, pull.threads![0]!.resolved]).toEqual([2, 1, 2, ['noor'], true]);
  expect(await wentOut(client, 'Keep it warm', 'Make it better', 'I changed it')).toEqual(['itself: push', 'itself: answer', 'itself: solve', 'itself: ask-review']);
};

// What is sent without Puffin hearing of it is the hard case, at every step. The answer has every case, and each case
// happens at one other step too. With PUFFIN_EVERY_STEP=1 all of them everywhere.
const isTried = (name: string, how: string) => !!process.env.PUFFIN_EVERY_STEP || how === 'lost' || name === 'the answer' || (name === 'the request' && how === 'the engine stops') || (name === 'a look' && how === 'away');

test.each(STEPS.flatMap(([name, at]) => hows.filter((how) => isTried(name, how)).map((how) => [name, how, at] as const)))('at %s, when it is "%s", everything is there once', async (_, how, at) => {
  const { client, chatId } = await watched();
  thread('Make it better.');
  if (how !== 'the engine stops') {
    await eventually(() => expect(turns).toHaveLength(1));
    github.fail(at, how);
    return once(client, chatId);
  }
  let hasStopped = false;
  github.after = (name) => {
    if (hasStopped || !turns.length || !at.test(name)) return;
    hasStopped = true;
    stop();
  };
  await eventually(() => expect(hasStopped).toBe(true));
  await sleep(200);
  await once(await again(chatId), chatId);
});

test('twice an answer that is lost, and GitHub that shows it late: it is there once', async () => {
  const { client, chatId } = await watched();
  thread('Make it better.');
  await eventually(() => expect(turns).toHaveLength(1));
  github.fail(/replies/, 'lost');
  github.fail(/^Full$/, 'away', 3);
  await once(client, chatId);
});

/** What the repository on the other side does with a push. "again": the first time only. */
const hook = (name: 'pre-receive' | 'post-receive', then: string) => writeFileSync(join(repo.git, 'hooks', name), `#!/bin/sh\n[ -e came ] && exit 0\ntouch came\n${then}\n`, { mode: 0o755 });
const came = () => existsSync(join(repo.git, 'came'));

test.each([
  ['refused', 'pre-receive', 'exit 1'],
  ['cut off after it arrived', 'post-receive', 'kill -9 $PPID'],
] as const)('a push that is %s is there once', async (_, name, then) => {
  const { client, chatId } = await watched();
  hook(name, then);
  thread('Make it better.');
  await once(client, chatId);
  expect([came(), turns.length]).toEqual([true, 1]);
});

test.each(['post-receive'] as const)('an engine that stops during the push, at %s, pushes once', async (name) => {
  const { chatId } = await watched();
  hook(name, 'sleep 1');
  thread('Make it better.');
  await eventually(() => expect(came()).toBe(true));
  stop();
  await sleep(200);
  const client = await again(chatId);
  await once(client, chatId);
  expect(turns).toHaveLength(1);
});

test('an engine that stops while the agent works begins that round again', async () => {
  const { chatId } = await watched();
  let isFirst = true;
  works((input, events) => (isFirst ? new Promise((done) => input.signal.addEventListener('abort', done)) : fixes(input, events)));
  thread('Make it better.');
  await eventually(() => expect(turns).toHaveLength(1));
  isFirst = false;
  stop();
  await once(await again(chatId), chatId);
});

describe('when nobody is signed in to the agent', { timeout: 120_000 }, () => {
  const no = { code: 'agent-not-signed-in' as const, message: 'Nobody is signed in.', fix: 'Sign in there. Then choose Continue.' };
  const out = () => new ProblemError(no.code, no.message, no.fix);
  /** The turns without the first, which began the watch. */
  const turnsOf = ({ client, chatId }: Watched) => client.chat(chatId).turns.slice(1);
  const setups = () => (existsSync(join(home, 'setups')) ? readFileSync(join(home, 'setups'), 'utf8').length : 0);
  async function begun() {
    const it = await watched();
    await it.client.ask('updateRepository', { repositoryId: it.repositoryId, setup: `printf x >> '${join(home, 'setups')}'` });
    const states = await it.client.watch(plugin, 'watches', {});
    return { ...it, problem: () => states.at(-1)!.watches.find((one) => one.chatId === it.chatId)!.problem };
  }

  test('and it says so itself, nothing starts until it says yes, and the copy stays as it is', async () => {
    const it = await begun();
    says(no);
    thread('Make it better.');
    await eventually(() => expect(it.problem()).toMatchObject({ code: 'agent-not-signed-in', fix: 'Sign in there. Puffin goes on by itself after that.' }));
    const before = asks;
    await eventually(() => expect(asks).toBeGreaterThan(before + 8));
    expect([turnsOf(it), setups(), cards(it.client, it.chatId)]).toEqual([[], 0, []]);
    says(null);
    await once(it.client, it.chatId);
    await eventually(() => expect(it.problem()).toBeNull());
    expect([turnsOf(it).length, setups()]).toEqual([1, 1]);
  });

  test.each([
    ['comes back to the window', (client: TestClient) => client.ask('setInView', { isInView: true })],
    ['chooses something in the chat', (client: TestClient, chatId: string) => client.ask('updateChat', { chatId, limit: 7 })],
  ])('it is asked at once when the user %s', async (_, act) => {
    stop();
    await run(gitWith({ ...paces, watch: { ...paces.watch, short: 12_000 } }));
    says(no);
    const it = await watched({ comments: [thread('Make it better.').comments[0]!.id] });
    await sleep(2_500); // Not twice within two seconds.
    const before = asks;
    await sleep(1_000);
    expect([asks - before, turnsOf(it)]).toEqual([0, []]);
    says(null);
    const from = Date.now();
    await act(it.client, it.chatId);
    await eventually(() => expect(turns).toHaveLength(1));
    expect(Date.now() - from).toBeLessThan(8_000); // By itself it would ask after more than that, and the turn comes after the question.
  });

  /** So long that nothing goes on by itself during a test. */
  const slow = async (short: number) => {
    stop();
    await run(gitWith({ ...paces, watch: { ...paces.watch, short } }));
  };

  test('it goes on as soon as the agent says yes to the engine, such as after signing in in a terminal', async () => {
    await slow(60_000);
    says(no);
    const it = await watched({ comments: [thread('Make it better.').comments[0]!.id] });
    await eventually(() => expect(asks).toBeGreaterThan(0));
    await sleep(500);
    expect(turnsOf(it)).toEqual([]);
    says(null);
    const from = Date.now();
    await eventually(() => expect(turns).toHaveLength(1), 30_000); // The engine asks every few seconds while something is wrong.
    expect(Date.now() - from).toBeLessThan(30_000);
  });

  /** Somebody who keeps working in Puffin. */
  async function clicking(client: TestClient, until: () => boolean) {
    while (!until()) {
      await client.ask('setInView', { isInView: true });
      await sleep(200);
    }
  }

  test('after a turn that failed on it, the user coming back lets it try again, once and not at each click', async () => {
    await slow(30_000);
    works(() => {
      throw out();
    });
    const it = await watched({ comments: [thread('Make it better.').comments[0]!.id] });
    await clicking(it.client, () => turnsOf(it).length === 2 && turnsOf(it)[1]!.state === 'failed');
    const [first, second] = turnsOf(it);
    expect(second!.startedAt - first!.endedAt!).toBeLessThan(30_000);
    const until = Date.now() + 7_000; // One that came as soon would be there by then.
    await clicking(it.client, () => Date.now() > until);
    expect(turnsOf(it)).toHaveLength(2);
    expect(cards(it.client, it.chatId)).toEqual([]);
  });

  test('a user who keeps working gets the card too, after at most one more try for each time that counts', { timeout: 400_000 }, async () => {
    const it = await begun();
    works(() => {
      throw out();
    });
    thread('Make it better.');
    await clicking(it.client, () => cards(it.client, it.chatId).length > 0);
    expect(cards(it.client, it.chatId)).toMatchObject([{ text: expect.stringContaining('could not begin 5 times') as unknown }]);
    expect(turnsOf(it).length).toBeGreaterThan(5);
    expect(turnsOf(it).length).toBeLessThan(10);
  });

  test('and only its turns say so, it waits longer each time, and asks the user after five', async () => {
    const it = await begun();
    works(() => {
      throw out();
    });
    thread('Make it better.');
    const card = await asked(it.client, it.chatId, 'signed-out', 100_000);
    expect(card.text).toBe('The agent could not begin 5 times. Nobody is signed in. Sign in there. Then choose Go on. Nothing was pushed or answered.');
    const all = turnsOf(it);
    expect(all.map(({ problem }) => problem?.code)).toEqual(Array(5).fill('agent-not-signed-in'));
    const pauses = all.slice(1).map(({ startedAt }, index) => startedAt - all[index]!.endedAt!);
    for (const [index, pause] of pauses.entries()) expect(pause, `pause ${index + 1}`).toBeGreaterThanOrEqual(paces.watch.short * 2 ** index);
    // It said yes all the time, so only the user knows that something changed.
    works(fixes);
    const before = asks;
    await eventually(() => expect(asks).toBeGreaterThan(before + 2));
    expect(turnsOf(it)).toHaveLength(5);
    await answerCard(it.client, card);
    await once(it.client, it.chatId);
  });

  test('the card goes away by itself when the agent says no and then yes, also after a restart', async () => {
    const it = await begun();
    works(() => {
      throw out();
    });
    thread('Make it better.');
    await asked(it.client, it.chatId, 'signed-out', 100_000);
    works(fixes);
    says(no);
    const before = asks;
    await eventually(() => expect(asks).toBeGreaterThan(before + 2));
    stop();
    const client = await again(it.chatId);
    await sleep(500);
    expect(client.chat(it.chatId).turns).toHaveLength(6);
    says(null);
    await once(client, it.chatId);
    expect(cards(client, it.chatId).map(({ state }) => state)).toEqual(['dropped']);
  });

  test('after it did something, that is work that was broken off', async () => {
    const it = await begun();
    works((_, events) => {
      events.text('half', 'I made something.');
      throw out();
    });
    thread('Make it better.');
    const card = await asked(it.client, it.chatId, 'unclear', 100_000);
    expect(card.text).toContain('The work was broken off 3 times.');
    expect(turnsOf(it)).toHaveLength(3);
  });

  test('when the tests failed, it does not hear that before somebody is signed in, and they do not run again and again', async () => {
    const it = await begun();
    await it.client.ask('updateRepository', { repositoryId: it.repositoryId, test: 'printf x >> runs; [ -e solved ]' });
    let copy = '';
    works(async (input, events) => {
      copy = input.repositories[0].folder;
      if (turns.length === 1) says(no);
      else write('solved', 'yes\n', copy);
      await fixes(input, events);
    });
    thread('Make it better.');
    await eventually(() => expect(it.problem()).toMatchObject({ code: 'agent-not-signed-in' }));
    const before = asks;
    await eventually(() => expect(asks).toBeGreaterThan(before + 5));
    expect([turns.length, readFileSync(join(copy, 'runs'), 'utf8')]).toEqual([1, 'x']);
    says(null);
    await ended(it.client, it.chatId);
    expect(turns).toHaveLength(2);
  });
});
