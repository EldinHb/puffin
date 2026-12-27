import { expect, test } from 'vitest';
import { eventually, online, stop } from './engine-client.ts';
import { refusal } from './github-client.ts';
import { commits, follow, is, reads, review, theirs, turnedOn } from './theirs.ts';
import { github, plugin, run } from './watch-client.ts';

// The trial, from a pull request at GitHub to what Puffin would have done with it. It approves nothing.

test('it notes what Puffin would have approved, and compares that with what the user did at GitHub', async () => {
  const [yes, no, quick, code] = [theirs(38), theirs(39), theirs(40), theirs(41, {}, 'src/a.ts')];
  reads();
  const on = await turnedOn();
  for (const number of [38, 39, 40]) await is(on, number, 'alone');
  await is(on, 41, 'kinds');
  await eventually(() => expect(on.row(38)?.stops).toEqual([]));
  expect(on.row(41)?.stops).toMatchObject([{ rule: 'kinds', about: 'src/a.ts' }]);
  expect(on.trial()).toMatchObject({ people: ['noor'], counts: { all: 4, would: 3, agreed: 0, missed: 0 }, hasNoChecks: false, isProven: false });

  review(yes, 'APPROVE');
  review(no, 'REQUEST_CHANGES');
  no.threads = [{ id: 'T1', resolved: false, path: 'docs/setup/39.md', line: 1, comments: [{ id: 'c1', author: 'sam', body: 'No.' }] }];
  // Between two looks at the list, so that it was never there with the approval.
  review(quick, 'APPROVE');
  quick.state = 'MERGED';
  await is(on, 38, 'agreed');
  await is(on, 39, 'missed');
  await is(on, 40, 'agreed');
  expect(on.one(40)!.state).toBe('merged');
  expect(on.one(39)).toMatchObject({ you: 'changes-asked', neverPath: 'docs/setup/**' });
  expect(on.trial().counts).toEqual({ all: 4, would: 3, agreed: 2, missed: 1 });

  // Another rule counts for all of it at once, also after a restart.
  await on.client.call(plugin, 'setRules', { repositoryId: on.repositoryId, paths: [on.one(39)!.neverPath!], kinds: ['docs', 'code'] });
  await eventually(() => expect(on.trial().counts).toEqual({ all: 4, would: 1, agreed: 0, missed: 0 }));
  await is(on, 41, 'alone');
  stop();
  await run();
  const again = await follow(await online(), on.repositoryId);
  expect(again.trial()).toMatchObject({ rules: { paths: ['docs/setup/**'], lines: 100 }, counts: { all: 4, would: 1 } });
  // It only looked.
  expect(github.calls.filter((name) => /^(POST|PATCH|PUT|DELETE)/.test(name))).toEqual([]);
  expect([yes, no, quick, code].flatMap(({ reviews }) => reviews)).toHaveLength(3);
});

test('checks that pass later count, also when the user said yes before that', async () => {
  const [slow, never] = [theirs(38, { checks: 'PENDING' }), theirs(39, { checks: 'SKIPPED' })];
  reads();
  const on = await turnedOn();
  await is(on, 38, 'checks');
  await is(on, 39, 'checks');
  review(slow, 'APPROVE');
  await eventually(() => expect(on.one(38)!.you).toBe('approved'));
  expect(on.one(38)!.is).toBe('stopped');
  slow.checks = 'SUCCESS';
  await is(on, 38, 'agreed');
  // What comes after the moment at which Puffin would have approved it changes nothing in that.
  slow.checks = 'FAILURE';
  slow.draft = true;
  await eventually(() => expect(on.row(38)?.isDraft).toBe(true));
  expect(on.one(38)!.is).toBe('agreed');
  expect(on.one(39)!.stops).toMatchObject([{ rule: 'checks' }]);
  expect(never.reviews).toEqual([]);
});

test('an agent that does not say that all is fine, somebody else who pushed, and a merge by GitHub itself stop it', async () => {
  theirs(38, { pushedBy: ['mallory', 'noor'] });
  theirs(39, { mergesItself: true });
  theirs(40, { author: 'tom' });
  reads();
  const on = await turnedOn();
  await is(on, 38, 'people');
  expect(on.one(38)!.stops).toMatchObject([{ rule: 'people', about: 'mallory' }]);
  await is(on, 39, 'target');
  await is(on, 40, 'people');
  expect(on.trial().others).toContain('tom');
  await on.client.call(plugin, 'setRules', { repositoryId: on.repositoryId, people: ['tom'] });
  await is(on, 40, 'alone');
  await is(on, 39, 'target');
  reads(false);
  theirs(42);
  await is(on, 42, 'read');
  await expect(on.client.call(plugin, 'setRules', { repositoryId: on.repositoryId, lines: 5000 })).rejects.toThrow();
  expect(await refusal(on.client.call(plugin, 'setRules', { repositoryId: 'other', lines: 5 }))).toBe('You do not trust this folder.');
});

test('a new commit is judged again, and with “never” the list says nothing of it', async () => {
  const pull = theirs(38);
  reads();
  const on = await turnedOn();
  await is(on, 38, 'alone');
  const first = on.one(38)!.commit;
  commits(pull, 'two\n', 'src/b.ts');
  await eventually(() => expect(on.row(38)).toMatchObject({ head: pull.headOid, status: { is: 'reviewed' }, stops: [{ rule: 'kinds' }] }));
  // Puffin would have approved the one before.
  expect(on.one(38)).toMatchObject({ commit: first, is: 'alone' });
  await on.client.call(plugin, 'setPulls', { repositoryId: on.repositoryId, approve: 'never' });
  await eventually(() => expect(on.row(38)?.stops).toBeUndefined());
});
