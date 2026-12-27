import { describe, expect, test } from 'vitest';
import { PullSettings, type AnyPull, type PullPlace } from '../src/plugins/git/contract.ts';
import type { PullStatus } from '../src/plugins/git/pull-status.ts';
import { grouped, loginOf, troubles } from '../src/ui/plugins/git/pull-list.ts';
import { withoutUnseen } from '../src/ui/lib/theirs.ts';

const pull = (number: number, isMine: boolean, status: PullStatus) => ({ source: { number }, isMine, status }) as unknown as AnyPull;
const place = (repositoryId: string, more: Partial<PullPlace> = {}): PullPlace => ({ repositoryId, repository: `garden/${repositoryId}`, login: 'sam', settings: PullSettings.parse({}), alsoFrom: [], lookedAt: 0, wrong: null, ...more });
const offline: PullPlace['wrong'] = { is: 'offline', until: null, problem: { code: 'github-unavailable', message: 'GitHub did not answer.', fix: null } };

describe('the list of all pull requests', () => {
  test('is by who has the ball, and keeps the order in each group', () => {
    const all = [pull(1, true, { is: 'checks' }), pull(2, false, { is: 'reviewed', comments: 0 }), pull(3, true, { is: 'ready' }), pull(4, true, { is: 'turn' }), pull(5, false, { is: 'merged' })];
    const numbers = (whose: 'all' | 'mine' | 'others') => grouped(all, whose).map(({ ball, pulls }) => [ball, pulls.map(({ source }) => source.number)]);
    expect(numbers('all')).toEqual([['you', [2, 3]], ['agent', [4]], ['others', [1]], ['done', [5]]]);
    expect(numbers('mine')).toEqual([['you', [3]], ['agent', [4]], ['others', [1]], ['done', []]]);
    expect(numbers('others')).toEqual([['you', [2]], ['agent', []], ['others', []], ['done', [5]]]);
  });

  test('says once what is wrong everywhere', () => {
    expect(troubles([place('a', { wrong: offline, lookedAt: null }), place('b', { wrong: offline, lookedAt: null })], String)).toEqual([{ is: 'offline', text: 'No connection. Puffin looks again by itself.' }]);
    expect(troubles([place('a'), place('b')], String)).toEqual([]);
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
