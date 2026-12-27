import { setTimeout as sleep } from 'node:timers/promises';
import { expect, onTestFinished, test } from 'vitest';
import type { DidOne, Host } from '../src/plugin-api/index.ts';
import { ProblemError } from '../src/protocol/index.ts';
import { NotDone } from '../src/plugins/git/github.ts';
import { Outward, sourceOf, type Errand } from '../src/plugins/git/outward.ts';
import { eventually } from './engine-client.ts';

// What goes out is in the record once, also when nobody knows whether it came. That the steps of a watch, a
// review and a pull request are in it, also after a crash, is in the tests of those.

/** Long enough that a test ends first. */
const NEVER = 600_000;

function made() {
  const data = new Map<string, unknown>();
  const all: DidOne[] = [];
  const write = (changes: Record<string, unknown>) => {
    for (const [key, value] of Object.entries(changes)) if (value === undefined) data.delete(key); else data.set(key, structuredClone(value));
  };
  const host = {
    store: { get: (key: string) => structuredClone(data.get(key)), list: (start: string) => [...data].filter(([key]) => key.startsWith(start)).map(([key, value]) => ({ key, value: structuredClone(value) })), write },
    did: (one: DidOne, changes = {}) => {
      write(changes);
      const at = all.findIndex(({ id }) => id === one.id);
      if (at < 0) all.push(one);
      else if (one.corrects) all[at] = one;
    },
  } as unknown as Host;
  /** As a new engine would. */
  const start = (tellAfter = NEVER) => {
    const out = new Outward(host, 1, tellAfter);
    onTestFinished(out.stop);
    return out;
  };
  return { all, data, start };
}

const url = 'https://github.com/garden/greenhouse/pull/7';
const about = { projectId: 'p', chatId: 'c', url, source: sourceOf({ url, repository: 'garden/greenhouse', number: 7 }), facts: ['You said yes to it.'] };
/** On the other side. */
let isThere = false;
let sent = 0;
const lost = new NotDone('github-unavailable', 'No answer.', null, false);
const solve = (more: object = {}): Errand<true> => ({
  thing: 'solve:T1', what: 'solve', url, by: 'yes', about, find: () => Promise.resolve(isThere || null),
  go: () => {
    sent++;
    isThere = true;
    return Promise.resolve(true);
  }, ...more,
});
const never = { go: () => Promise.reject(lost), find: () => Promise.resolve(null) };
const fresh = () => {
  isThere = false;
  sent = 0;
  return made();
};

test('it is there once with what is known, and once more when it is done again later', async () => {
  const { all, data, start } = fresh();
  const out = start();
  await out.send(solve({ shown: () => ({ url: `${url}#1` }) }));
  expect(all).toMatchObject([{ what: 'solve', by: 'yes', projectId: 'p', chatId: 'c', url: `${url}#1`, source: { number: 7, title: 'Pull request 7' }, facts: ['You said yes to it.'] }]);
  expect(data.size).toBe(0);
  out.isThere('solve:T1'); // Nothing of it was left to write down.
  expect(all).toHaveLength(1);
  isThere = false;
  await out.send(solve());
  expect(all).toHaveLength(2);
});

test('asked twice at the same time it goes once and is there once', async () => {
  const { all, start } = fresh();
  const out = start();
  await Promise.all([out.send(solve()), out.send(solve())]);
  expect([sent, all.length]).toEqual([1, 1]);
});

test('what is refused, or may not go, is not there', async () => {
  const { all, data, start } = fresh();
  const out = start(20);
  await expect(out.send(solve({ go: () => Promise.reject(new NotDone('invalid', 'No.', null, true, 422)) }))).rejects.toThrow('No.');
  await expect(out.send(solve({ may: () => false }))).rejects.toThrow();
  out.setPaused(true);
  await expect(out.send(solve({ by: 'itself' }))).rejects.toThrow();
  out.setPaused(false);
  // Of a push the branch itself tells it, whatever git said.
  await expect(out.send(solve({ thing: 'push:1', what: 'push', go: () => Promise.reject(new ProblemError('internal', 'The hook says no.')) }))).rejects.toThrow('hook');
  await sleep(100);
  expect([all, [...data.keys()].filter((key) => key.startsWith('note:'))]).toEqual([[], []]);
});

test('sent when the engine ended: found after it, or sent again, it is there once', async () => {
  for (const came of [true, false]) {
    const { all, data, start } = fresh();
    void start().send(solve({ go: () => new Promise(() => {}) }));
    await eventually(() => expect(data.has('note:solve:T1')).toBe(true));
    expect(all).toEqual([]);
    const out = start();
    if (came) out.isThere('solve:T1');
    else await out.send(solve({ by: 'user' }));
    out.isThere('solve:T1');
    expect(all).toMatchObject([{ by: came ? 'yes' : 'user' }]);
    expect(data.has('note:solve:T1')).toBe(false);
  }
});

test.each(['approve', 'merge'] as const)('%s, and the engine ended when GitHub had it: the next one looks first, and it goes once', async (what) => {
  const { all, start } = fresh();
  const one = (more: object = {}) => ({ ...solve(more), id: `${what}:${url}:c1`, thing: undefined, what, by: 'itself' as const });
  void start().send(one({ go: () => {
    sent++;
    isThere = true;
    return new Promise(() => {});
  } }));
  await eventually(() => expect(sent).toBe(1));
  await start().send(one());
  expect([sent, all.length]).toEqual([1, 1]);
});

test('when nobody knows whether it came, the record says so after a while, also after a restart', async () => {
  const { all, start } = fresh();
  await expect(start().send(solve(never))).rejects.toThrow('No answer.');
  await expect(start().send(solve({ ...never, thing: 'push:1', what: 'push', find: () => Promise.reject(lost) }))).rejects.toThrow('No answer.');
  expect(all).toEqual([]);
  const out = start(20);
  await eventually(() => expect(all).toHaveLength(2));
  for (const one of all) expect(one.facts).toEqual(['You said yes to it.', 'Puffin does not know whether it arrived, because GitHub did not say so.']);
  await sleep(100);
  out.isThere('solve:T1', { url: `${url}#1` }); // It came after all, and that takes the place of what was not known.
  expect(all).toHaveLength(2);
  expect(all.find(({ what }) => what === 'solve')).toMatchObject({ url: `${url}#1`, facts: ['You said yes to it.'] });
  expect(all.find(({ what }) => what === 'push')!.facts).toHaveLength(2);
});

test('sent again after that it is a new one, because the first did not come', async () => {
  const { all, start } = fresh();
  const out = start(20);
  await expect(out.send(solve(never))).rejects.toThrow('No answer.');
  await eventually(() => expect(all).toHaveLength(1));
  await out.send(solve());
  expect(all.map(({ facts }) => facts!.length)).toEqual([2, 1]);
});

test('one that an earlier version sent is there when it is found', async () => {
  const { all, start } = fresh();
  isThere = true;
  await start().send(solve({ id: 'answer:1', thing: undefined, what: 'answer', mayBeThere: true }));
  expect([sent, all.map(({ what }) => what)]).toEqual([0, ['answer']]);
});

const answer = (more: object = {}) => solve({ id: 'answer:1', thing: undefined, what: 'answer', ...more });
const refused = { go: () => Promise.reject(new NotDone('invalid', 'You may not.', null, true)) };

test('an unsure try that is not there when Puffin looks leaves nothing to tell, after a certain refusal', async () => {
  const { all, data, start } = fresh();
  const out = start(200);
  await expect(out.send(answer(never))).rejects.toThrow('No answer.');
  await expect(out.send(answer(refused))).rejects.toThrow('You may not.');
  expect([...data.keys()]).toEqual([]);
  await sleep(400);
  expect(all).toEqual([]);
});

test('what was told as not known says that it did not arrive, once Puffin looked and sends it again', async () => {
  for (const next of [{}, refused]) {
    const { all, start } = fresh();
    const out = start(20);
    await expect(out.send(answer(never))).rejects.toThrow('No answer.');
    await eventually(() => expect(all).toHaveLength(1));
    await out.send(answer(next)).catch(() => {});
    expect(all[0]!.facts).toEqual(['You said yes to it.', 'It did not arrive: Puffin looked, and GitHub does not show it.']);
    expect(all).toHaveLength('go' in next ? 1 : 2);
  }
});

test('what somebody else settled is corrected in the record, or never comes in it', async () => {
  for (const isTold of [true, false]) {
    const { all, data, start } = fresh();
    const out = start(isTold ? 20 : NEVER);
    await expect(out.send(answer(never))).rejects.toThrow('No answer.');
    if (isTold) await eventually(() => expect(all).toHaveLength(1));
    out.missed('answer:1', 'Somebody else did.');
    expect(all.map(({ facts }) => facts)).toEqual(isTold ? [['You said yes to it.', 'Somebody else did.']] : []);
    expect([...data.keys()]).toEqual([]);
  }
});
