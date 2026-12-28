import { describe, expect, test } from 'vitest';
import { PullSettings, type AnyPull, type PullPlace, type TriedPull } from '../src/plugins/git/contract.ts';
import type { PullStatus } from '../src/plugins/git/pull-status.ts';
import { approvedAtOnce, grouped, isSaidByMerge, loginOf, mergedAtOnce, ownWay, saysOf, troubles, withoutAsking } from '../src/ui/plugins/git/pull-list.ts';
import { inTrial, ofKinds, startOf, startOfMerges, withTyped } from '../src/ui/plugins/git/rule-text.ts';
import { withoutUnseen } from '../src/ui/lib/theirs.ts';

const pull = (number: number, isMine: boolean, status: PullStatus, since = 0) => ({ source: { number }, isMine, status, since }) as unknown as AnyPull;
const place = (repositoryId: string, more: Partial<PullPlace> = {}): PullPlace => ({ repositoryId, repository: `garden/${repositoryId}`, login: 'sam', settings: PullSettings.parse({}), alsoFrom: [], lookedAt: 0, wrong: null, ...more });
const offline: PullPlace['wrong'] = { is: 'offline', until: null, problem: { code: 'github-unavailable', message: 'GitHub did not answer.', fix: null } };

describe('the list of all pull requests', () => {
  test('is by who has the ball, and what waits for the user stands as in the Inbox', () => {
    const all = [pull(1, true, { is: 'checks' }), pull(2, false, { is: 'reviewed', comments: 0 }), pull(3, true, { is: 'ready' }), pull(4, true, { is: 'turn' }), pull(5, false, { is: 'merged' })];
    const numbers = (whose: 'all' | 'mine' | 'others') => grouped(all, whose).map(({ ball, pulls }) => [ball, pulls.map(({ source }) => source.number)]);
    expect(numbers('all')).toEqual([['you', [3, 2]], ['agent', [4]], ['others', [1]], ['done', [5]]]);
    expect(numbers('mine')).toEqual([['you', [3]], ['agent', [4]], ['others', [1]], ['done', []]]);
    expect(numbers('others')).toEqual([['you', [2]], ['agent', []], ['others', []], ['done', [5]]]);
  });

  test('begins with a disagreement, then what is ready, then reviews, each time the oldest first', () => {
    const all = [pull(1, false, { is: 'reviewed', comments: 2 }, 5), pull(2, false, { is: 'asks-review' }, 4), pull(3, true, { is: 'comments', comments: 1 }), pull(4, true, { is: 'to-merge' }), pull(5, true, { is: 'ready' }, 9), pull(6, true, { is: 'ready' }, 8), pull(7, true, { is: 'left', who: ['noor'] })];
    expect(grouped(all, 'all')[0]!.pulls.map(({ source }) => source.number)).toEqual([7, 6, 5, 4, 3, 1, 2]);
  });

  test('says once what is wrong everywhere', () => {
    expect(troubles([place('a', { wrong: offline, lookedAt: null }), place('b', { wrong: offline, lookedAt: null })], String)).toEqual([{ is: 'offline', text: 'No connection. Puffin looks again by itself.' }]);
    expect(troubles([place('a'), place('b')], String)).toEqual([]);
  });

  test('names each that goes by itself although its repository does not', () => {
    const mine = (number: number, own: object, more: object = {}) => ({ ...pull(number, true, { is: 'checks' }), repositoryId: 'a', state: 'open', own, ...more }) as AnyPull;
    const chosen = { does: 'by-itself', isChosen: true };
    const all = [mine(9, chosen), mine(4, chosen), mine(5, { does: 'by-itself', isChosen: false }), mine(6, { does: 'prepare', isChosen: true }), mine(7, chosen, { state: 'merged' }), mine(8, chosen, { repositoryId: 'b' })];
    const on = (id: string, own: PullPlace['settings']['own']) => place(id, { settings: PullSettings.parse({ isOn: true, own }) });
    expect(ownWay([on('a', 'prepare'), place('b')], all)).toEqual([{ repositoryId: 'a', numbers: [4, 9] }]);
    expect(ownWay([on('a', 'by-itself')], all)).toEqual([]);
  });

  test('says of who is at work that it finishes before a pause', () => {
    expect(saysOf({ status: { is: 'reviews' } }, true)).toBe('The agent reviews it now, then waits');
    expect(saysOf({ status: { is: 'reviews' } }, false)).toBe('The agent reviews it now');
    expect(saysOf({ status: { is: 'paused' } }, true)).toBe('Paused until you go on');
    expect(saysOf({ status: { is: 'to-merge' } }, false)).toBe('Ready to merge');
    expect(saysOf({ status: { is: 'to-merge' }, blocked: 'No.' }, false)).toBe('Cannot be merged yet');
  });

  test('leaves a reason to the merge part above, and says itself what is not there', () => {
    const isSaid = (status: PullStatus, more: Partial<AnyPull> = {}, isMine = true) => isSaidByMerge({ ...pull(1, isMine, status), ...more });
    expect(isSaid({ is: 'checks' })).toBe(true);
    expect(isSaid({ is: 'to-merge' }, { blocked: 'No.' })).toBe(true);
    expect(isSaid({ is: 'to-merge' })).toBe(false);
    expect(isSaid({ is: 'checks' }, { blocked: 'It is a draft.' })).toBe(false); // The merge part gives another reason.
    expect(isSaid({ is: 'turn' })).toBe(false);
    expect(isSaid({ is: 'checks' }, {}, false)).toBe(false);
  });

  test('names the account only when there is one', () => {
    expect(loginOf([place('a'), place('b')])).toBe('sam');
    expect(loginOf([place('a'), place('b', { login: 'kim' })])).toBe('you');
    expect(loginOf([place('a', { login: null })])).toBe('you');
  });
});

describe('what a yes to "by itself" starts with', () => {
  const of = (number: number, more: object = {}) => ({ source: { url: `u${number}` }, repositoryId: 'a', isMine: false, head: 'c1', status: { is: 'reviewed', comments: 0 }, ...more }) as unknown as AnyPull;
  const tried = (number: number, more: object = {}) => ({ source: { url: `u${number}` }, commit: 'c1', state: 'open', is: 'alone', ...more }) as unknown as TriedPull;

  test('approving counts only what was read as it is now, is clean and holds to all rules', () => {
    const count = (pull: object, look: object = {}) => approvedAtOnce('a', [of(1, pull)], [tried(1, look)]);
    expect(count({})).toBe(1);
    expect([{ repositoryId: 'b' }, { isMine: true }, { head: 'c2' }, { asOf: 5 }, { status: { is: 'reviewed', comments: 2 } }, { status: { is: 'approved', at: 1 } }].map((one) => count(one))).toEqual([0, 0, 0, 0, 0, 0]);
    expect([{ is: 'stopped' }, { state: 'merged' }].map((one) => count({}, one))).toEqual([0, 0]);
  });

  test('merging counts only what nothing is known against', () => {
    const count = (more: object) => mergedAtOnce('a', [of(1, { isMine: true, status: { is: 'to-merge' }, own: { does: 'prepare' }, ...more })]);
    expect(count({})).toBe(1);
    expect([{ blocked: 'No.' }, { merge: { stops: [{}] } }, { own: { does: 'nothing' } }, { status: { is: 'left-ready' } }, { isMine: false }].map(count)).toEqual([0, 0, 0, 0, 0]);
  });

  test('is said with its number, and with the most in a day', () => {
    const rules = { perDay: 10 };
    expect([startOf(3, { rules }), startOf(1, { rules }), startOf(0, { rules })]).toEqual(['This starts with the 3 that are open now.', 'This starts with the 1 that is open now.', 'None of those that are open now meets your rules, so it starts with the next one.']);
    expect([startOf(3, { today: 8, rules }), startOf(3, { today: 10, rules })]).toEqual(['This starts with the 3 that are open now: 2 of them at once, because not more than 10 go out in a day.', 'This starts with the 3 that are open now: none of them at once, because not more than 10 go out in a day.']);
    expect([startOfMerges(1), startOfMerges(0)]).toEqual(['This can start at once, with the 1 that is ready now.', 'None of yours is ready to merge now.']);
  });
});

test('words of others keep their letters and lose what cannot be seen', () => {
  expect(withoutUnseen('Safe\u202E txt\u200B\u0007.exe\u00A0now\nand on')).toBe('Safe txt.exe now\nand on');
});

test('typing in a list does not undo what was added to it meanwhile', () => {
  expect(withTyped(['a', 'new'], ['a'], ['a', 'b'])).toEqual(['new', 'a', 'b']);
  expect(withTyped(['a', 'new'], ['a'], ['b'])).toEqual(['new', 'b']);
});

describe('what goes out without asking', () => {
  const names = (settings: object) => withoutAsking(PullSettings.parse(settings)).map(({ does }) => does);

  test('is nothing by default, and approving needs that others are read at all', () => {
    expect(names({})).toEqual([]);
    expect(names({ approve: 'by-itself', merge: 'ask' })).toEqual(['Approve']);
    expect(names({ approve: 'by-itself', merge: 'by-itself', reviews: 'nothing' })).toEqual(['Merge']);
  });
});

test('the yes to approving says what the trial did', () => {
  const said = (all: number, would: number, agreed: number, missed: number, hasNoChecks = false) => inTrial({ counts: { all, would, agreed, missed }, hasNoChecks });
  expect(said(10, 5, 3, 1)).toBe('In the trial these rules would have approved 5 of 10. You approved 3 of those too, and did not agree with 1.');
  expect(said(4, 2, 0, 0)).toBe('In the trial these rules would have approved 2 of 4. You did not look at any of those yet.');
  expect(said(0, 0, 0, 0)).toBe('The trial has nothing to compare yet.');
  expect(said(3, 0, 0, 0, true)).toContain('has no checks');
  expect([ofKinds(['docs', 'texts']), ofKinds([])]).toEqual(['Only documentation, texts and translations', 'No kind of file, so nothing is approved']);
});
