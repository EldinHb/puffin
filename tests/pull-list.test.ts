import { describe, expect, test } from 'vitest';
import { PullSettings, type AnyPull, type PullPlace } from '../src/plugins/git/contract.ts';
import type { PullStatus } from '../src/plugins/git/pull-status.ts';
import { grouped, loginOf, ownWay, saysOf, troubles } from '../src/ui/plugins/git/pull-list.ts';
import { withTyped } from '../src/ui/plugins/git/rule-text.ts';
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
    const all = [pull(1, false, { is: 'reviewed', comments: 2 }, 5), pull(2, false, { is: 'asks-review' }, 4), pull(3, true, { is: 'before', comments: 1, checks: 0 }), pull(4, true, { is: 'to-merge' }), pull(5, true, { is: 'ready' }, 9), pull(6, true, { is: 'ready' }, 8), pull(7, true, { is: 'left', who: ['noor'] })];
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
    expect(saysOf({ is: 'reviews' }, true)).toBe('Reviews it now, then waits');
    expect(saysOf({ is: 'reviews' }, false)).toBe('Reviews it now');
    expect(saysOf({ is: 'paused' }, true)).toBe('Paused');
  });

  test('names the account only when there is one', () => {
    expect(loginOf([place('a'), place('b')])).toBe('sam');
    expect(loginOf([place('a'), place('b', { login: 'kim' })])).toBe('you');
    expect(loginOf([place('a', { login: null })])).toBe('you');
  });
});

test('words of others keep their letters and lose what cannot be seen', () => {
  expect(withoutUnseen('Safe\u202E txt\u200B\u0007.exe\u00A0now\nand on')).toBe('Safe txt.exe now\nand on');
});

test('typing in a list does not undo what was added to it meanwhile', () => {
  expect(withTyped(['a', 'new'], ['a'], ['a', 'b'])).toEqual(['new', 'a', 'b']);
  expect(withTyped(['a', 'new'], ['a'], ['b'])).toEqual(['new', 'b']);
});
