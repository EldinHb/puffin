import { describe, expect, test } from 'vitest';
import type { AnyPull, EndedPull, Side } from '../src/plugins/git/contract.ts';
import { afterSays, deletableSides, deleteButton, doneOf, factsOf, goesAtOnce, headOf, lineOfPulls, NOTHING_BEHIND, sidesOf, type CardNow, type ChatNow, type Now } from '../src/ui/plugins/git/card-words.ts';

const STOP = { approval: { rule: 'approval', why: 'Nobody approved it.', about: null, isForUser: true, waits: 'approval' } } as const;
const open = (more: Partial<AnyPull> = {}): AnyPull => ({
  source: { kind: 'pull-request', url: 'https://github.com/garden/greenhouse/pull/52', repository: 'garden/greenhouse', number: 52, title: 'Open the roof' },
  base: 'main', branch: 'open-roof', checks: 'passed', checkCounts: { passed: 6, running: 0, failed: 0 }, review: 'approved', openComments: 0, isDraft: false, status: { is: 'to-merge' }, chat: null, workId: null,
  standing: { commit: 'a1b2c3d', base: 'main', not: null, approvedBy: ['noor'], earlierBy: [], needsReview: true, onlyBot: false },
  merge: { commit: 'a1b2c3d', base: 'main', way: 'squash', ways: ['squash'], approvedBy: ['noor'], stops: [] },
  autoMerge: { commit: 'a1b2c3d', base: 'main', way: 'squash', ways: ['squash'], isOn: false, by: 'puffin', can: ['puffin'], waitsFor: { approval: true, checks: true }, removes: false, who: null, not: null },
  ...more,
} as AnyPull);
const now = (pull: AnyPull | undefined, more: Partial<Now> = {}): Now => ({ pull, ended: undefined, number: 52, of: null, isMerging: false, isUnsure: false, isPaused: false, behind: NOTHING_BEHIND, isLost: false, ...more });
const waiting = (more: Partial<AnyPull> = {}) => open({ status: { is: 'waits-review', who: ['noor'] }, review: 'asked', standing: { commit: 'a1b2c3d', base: 'main', not: null, approvedBy: [], earlierBy: [], needsReview: true, onlyBot: false }, merge: { commit: 'a1b2c3d', base: 'main', way: 'squash', ways: ['squash'], approvedBy: [], stops: [STOP.approval] }, ...more });
const blocked = (not: NonNullable<AnyPull['standing']>['not'], more: Partial<AnyPull> = {}) => open({ merge: undefined, standing: { ...open().standing!, not }, ...more });
const side = (is: Side['is'], why: string | null = null, canRemove = false): Side => ({ is, why, canRemove });
const ended = (there: Side, here: Side, state: 'merged' | 'closed' = 'merged'): EndedPull => ({ source: open().source, repositoryId: 'r', state, at: 1, by: 'noor', byPuffin: false, commit: 'abc', base: 'main', branch: 'open-roof', there, here });

describe('the heading and the buttons', () => {
  test('only a pull request that is ready has Merge', () => {
    expect(headOf(now(open()))).toMatchObject({ row: 'ready', title: 'Pull request 52: ready to merge', main: 'merge', others: [] });
    expect(headOf(now(waiting()))).toMatchObject({ row: 'approval', title: 'Pull request 52: waits for approval', main: 'auto', others: ['anyway'] });
  });
  test('the first that is so gives the heading', () => {
    expect(headOf(now(open({ checks: 'failed', openComments: 2 }))).row).toBe('check');
    expect(headOf(now(open({ openComments: 2 }))).title).toBe('Pull request 52 has 2 open comments');
    expect(headOf(now(open({ review: 'changes-asked', checks: 'failed' }))).row).toBe('changes');
    expect(headOf(now(open(), { isMerging: true })).title).toBe('Merging pull request 52…');
    expect(headOf(now(open(), { isUnsure: true }))).toMatchObject({ row: 'unsure', main: null });
    expect(headOf(now(undefined))).toMatchObject({ row: 'asking' });
    expect(headOf(now(undefined, { isLost: true }))).toMatchObject({ title: 'Pull request 52', icon: 'cloud_off' });
  });
  test('where GitHub does not allow it there is no button to merge', () => {
    for (const not of ['draft', 'clash', 'behind', 'no-right', 'needs-queue', 'unknown'] as const) {
      const { main, others } = headOf(now(blocked(not, { autoMerge: { ...open().autoMerge!, not: 'No.' } })));
      expect([main, ...others], not).not.toContain('merge');
      expect([main, ...others], not).not.toContain('anyway');
    }
    expect(headOf(now(blocked('draft'))).main).toBe('ready');
    expect(headOf(now(blocked('behind'))).main).toBe('update');
  });
  test('what only Puffin stops for never leaves a plain Merge', () => {
    const stopped = (rule: 'comments' | 'agent') => open({ merge: { ...open().merge!, stops: [{ rule, why: 'Something is open.', about: null, isForUser: true }] } });
    expect(headOf(now(stopped('comments')))).toMatchObject({ row: 'comments', main: 'look', others: ['anyway', 'auto'] });
    expect(headOf(now(stopped('agent')))).toMatchObject({ row: 'ready', main: 'anyway', others: [] });
  });
  test('work that is not in it yet takes the word ready away', () => {
    expect(headOf(now(open(), { behind: { ...NOTHING_BEHIND, toPush: 2 } }))).toMatchObject({ row: 'not-all', main: 'push', others: ['anyway'] });
  });
});

describe('the four facts', () => {
  const words = (pull: AnyPull) => factsOf(pull).map(({ is, words }) => `${is}: ${words}`);
  test('all four, also when all are done', () => {
    expect(words(open())).toEqual(['done: Approved by noor', 'done: All 6 checks passed', 'done: No open comments', 'done: Can go into main']);
  });
  test('what waits and what is in the way', () => {
    expect(words(waiting({ checks: 'running', checkCounts: { passed: 4, running: 2, failed: 0 }, openComments: 1 }))).toEqual([
      'waiting: Nobody approved it yet. A review of noor is asked', 'waiting: 2 of 6 checks still run', 'way: 1 open comment', 'done: Can go into main',
    ]);
    expect(words(blocked('clash'))[3]).toBe('way: Clashes with main');
  });
});

test('it goes in right after the yes only when nothing that is ticked is left', () => {
  expect(goesAtOnce(waiting(), { approval: false, checks: true })).toBe(true);
  expect(goesAtOnce(waiting(), { approval: true, checks: true })).toBe(false);
  expect(goesAtOnce(waiting({ openComments: 1 }), { approval: false, checks: true })).toBe(false);
});

describe('after the merge', () => {
  test('the button names where Puffin can delete it', () => {
    expect(deleteButton(ended(side('stays', null, true), side('stays', null, true)))).toBe('Delete it on GitHub and here');
    expect(deleteButton(ended(side('removed'), side('stays', 'Open.', true)))).toBe('Delete it here');
    expect(deleteButton(ended(side('removed'), side('removed')))).toBeNull();
    expect(deletableSides(ended(side('removed'), side('stays', null, true)))).toEqual(['here']);
  });
  test('nothing is called deleted before it is known', () => {
    expect(sidesOf(ended(side('removed'), side('removed'))).map(({ words }) => words)).toEqual(['open-roof is deleted, on GitHub and on this computer']);
    expect(sidesOf(ended(side('unknown', 'Name the remote.'), side('going', 'Pull requests are paused.'))).map(({ words }) => words)).toEqual([
      'Puffin does not know yet whether open-roof is deleted on GitHub. Name the remote.', 'open-roof is still on this computer, and will be deleted. Pull requests are paused.',
    ]);
  });
});

const card = (pull: AnyPull | undefined, over?: EndedPull, number = 52): CardNow => ({ url: `u${number}`, number, pull, ended: over, head: headOf(now(pull, { ended: over, number })) });

test('one line, about the card that needs the user most', () => {
  expect(lineOfPulls([card(waiting())])).toBeNull();
  expect(lineOfPulls([card(waiting({ autoMerge: { ...open().autoMerge!, isOn: true } }))])?.words).toBe('goes in by auto merge once it is approved and all checks passed');
  expect(lineOfPulls([card(open({ checks: 'failed' }), undefined, 51), card(open())])).toMatchObject({ url: 'u52', words: 'ready to merge' });
  expect(lineOfPulls([card(undefined, ended(side('stays', 'It is open.'), side('removed')))])?.words).toBe('but open-roof is still there');
});

describe('whether the work is done', () => {
  const merged = card(undefined, ended(side('stays'), side('removed')));
  const chat = (more: Partial<ChatNow> = {}): ChatNow => ({ cards: [merged], hasResult: false, cameAfter: null, noPull: null, isBusy: false, current: { branches: ['open-roof'], isMerged: true }, ...more });
  test('done, with what a new message starts', () => {
    expect(doneOf(chat())).toMatchObject({ isDone: true, words: 'Pull request 52 is merged into main.', next: 'A new message starts a new branch from the default branch.' });
  });
  test('not done while something is left, the worst first', () => {
    expect(doneOf(chat({ cards: [merged, card(waiting(), undefined, 53)] }))?.words).toBe('Pull request 52 is merged. 53 is still open: waits for approval.');
    expect(doneOf(chat({ hasResult: true, noPull: 'other' }))?.words).toBe('Pull request 52 is merged. other has no pull request yet.');
    expect(doneOf(chat({ isBusy: true }))).toBeNull();
    expect(doneOf(chat({ cards: [card(open())] }))).toBeNull();
  });
});

describe('the question never promises more than happens', () => {
  const after = (byGitHub: boolean) => open({ after: { removes: false, byGitHub, not: null } });
  test('GitHub deletes its own also without the tick', () => {
    expect(afterSays(after(false), false, true)).toBe('The branch stays.');
    expect(afterSays(after(true), false, true)).toBe('Puffin deletes nothing, but GitHub deletes open-roof there by itself.');
  });
  test('where nothing says whether it is on this computer, both places are named', () => {
    expect(afterSays(after(false), true, undefined)).toBe('Then Puffin deletes open-roof, on GitHub, and on this computer if it is there.');
    expect(afterSays(after(false), true, false)).toBe('Then Puffin deletes open-roof, on GitHub.');
  });
});

test('a run in which every check was skipped is no check', () => {
  const skipped = open({ hasRun: false, checkCounts: { passed: 0, running: 0, failed: 0 } });
  expect(headOf(now(skipped)).row).toBe('no-check');
  expect(factsOf(skipped)[1]).toMatchObject({ is: 'waiting', words: 'No check ran, so nothing says that it works' });
  expect(goesAtOnce(skipped, { approval: false, checks: true })).toBe(false);
});

test('auto merge is not said to go over a request for changes', () => {
  const auto = { ...open().autoMerge!, isOn: true, waitsFor: { approval: false, checks: true } };
  expect(factsOf(waiting({ autoMerge: auto }))[0]!.words).toContain('Auto merge does not wait for this');
  expect(factsOf(open({ review: 'changes-asked', autoMerge: auto }))[0]!.words).toBe('Somebody asks for changes');
});

test('work that stayed on the branch keeps the chat from being done', () => {
  const over = ended(side('removed'), { ...side('stays', 'It is not at what was merged.', true), hasMore: true });
  const card: CardNow = { url: over.source.url, number: 52, head: headOf(now(undefined, { ended: over })), pull: undefined, ended: over };
  const chat: ChatNow = { cards: [card], hasResult: false, cameAfter: null, noPull: null, isBusy: false, current: null };
  expect(doneOf(chat)).toMatchObject({ isDone: false, words: 'Pull request 52 is merged, but open-roof has commits that are not in main.' });
});

test('a new branch is promised only when every branch of the chat is merged', () => {
  const over = ended(side('removed'), side('removed'));
  const card: CardNow = { url: over.source.url, number: 52, head: headOf(now(undefined, { ended: over })), pull: undefined, ended: over };
  const chat: ChatNow = { cards: [card], hasResult: false, cameAfter: null, noPull: null, isBusy: false, current: { branches: ['open-roof', 'fix/shade'], isMerged: false } };
  expect(doneOf(chat)!.next).toBe('A new message goes on with open-roof and fix/shade.');
  expect(doneOf({ ...chat, current: { branches: ['open-roof'], isMerged: true } })!.next).toBe('A new message starts a new branch from the default branch.');
});

test('the line promises of auto merge only what whoever merges it waits for', () => {
  const line = (by: 'puffin' | 'github', isPaused: boolean) => {
    const pull = waiting({ autoMerge: { ...open().autoMerge!, isOn: true, by } });
    return lineOfPulls([{ url: pull.source.url, number: 52, head: headOf(now(pull, { isPaused })), pull, ended: undefined, isPaused }])?.words;
  };
  expect(line('puffin', false)).toBe('goes in by auto merge once it is approved and all checks passed');
  expect(line('puffin', true)).toBe('auto merge is paused');
  expect(line('github', true)).toBe('goes in by auto merge once the rules of the repository allow it');
});
