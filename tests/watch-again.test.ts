import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { expect, test, vi } from 'vitest';
import { ProblemError } from '../src/protocol/index.ts';
import { eventually, stop } from './engine-client.ts';
import { again, cards, commits, ended, fixes, github, plugin, pull, repo, rounds, thread, turns, watched, works, written } from './watch-client.ts';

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
};

test.each(STEPS.flatMap(([name, at]) => hows.map((how) => [name, how, at] as const)))('at %s, when it is "%s", everything is there once', async (_, how, at) => {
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
  ['cut off before it arrived', 'pre-receive', 'kill -9 $PPID'],
] as const)('a push that is %s is there once', async (_, name, then) => {
  const { client, chatId } = await watched();
  hook(name, then);
  thread('Make it better.');
  await once(client, chatId);
  expect([came(), turns.length]).toEqual([true, 1]);
});

test.each(['pre-receive', 'post-receive'] as const)('an engine that stops during the push, at %s, pushes once', async (name) => {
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

test('when nobody is signed in to the agent, the round waits for that and does not use up its tries', { timeout: 120_000 }, async () => {
  const { client, chatId } = await watched();
  let isOut = true;
  works((input, events) => {
    if (isOut) throw new ProblemError('agent-not-signed-in', 'Nobody is signed in.', 'Sign in there. Then choose Continue.');
    return fixes(input, events);
  });
  const failed = () => client.chat(chatId).turns.filter(({ state }) => state === 'failed').length;
  const states = await client.watch(plugin, 'watches', {});
  const watch = () => states.at(-1)!.watches.find((one) => one.chatId === chatId)!;
  thread('Make it better.');
  // One more than the times that a round can be broken off.
  await vi.waitFor(() => expect(failed()).toBe(4), { timeout: 60_000 });
  await eventually(() => expect(watch().problem).toMatchObject({ code: 'agent-not-signed-in', fix: 'Sign in there. Puffin tries it again by itself.' }));
  isOut = false;
  await once(client, chatId);
  await eventually(() => expect(watch().problem).toBeNull());
  expect(cards(client, chatId)).toEqual([]);
});
