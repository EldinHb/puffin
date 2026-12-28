import { expect, test } from 'vitest';
import { backInWords, ballOf, beforeInWords, inWords, PullStatus, waitOf } from '../src/plugins/git/pull-status.ts';

const at1312 = new Date().setHours(13, 12, 0, 0);
test.each<[PullStatus, string, string]>([
  [{ is: 'left', who: ['noor'] }, 'you', 'noor and the agent do not agree'],
  [{ is: 'left', who: ['a', 'b', 'c', 'd'] }, 'you', 'a, b and 2 others and the agent do not agree'],
  [{ is: 'ready' }, 'you', 'The agent is done, and waits for your yes'],
  [{ is: 'reviewed', comments: 2 }, 'you', 'The agent read it and has 2 comments'],
  [{ is: 'reviewed', comments: 0 }, 'you', 'The agent read it and has no comments'],
  [{ is: 'works', comments: 2, who: ['tom'], checks: 0, round: 1, of: 3 }, 'agent', 'Works on 2 comments of tom, round 1 of 3'],
  [{ is: 'works', comments: 0, who: [], checks: 1, round: 2, of: 3 }, 'agent', 'Fixes a failed check, round 2 of 3'],
  [{ is: 'works', comments: 1, who: ['tom', 'noor'], checks: 2, round: 3, of: 3 }, 'agent', 'Works on 1 comment of tom and noor and 2 failed checks, round 3 of 3'],
  [{ is: 'paused' }, 'agent', 'Paused until you go on'],
  [{ is: 'waits-review', who: ['ravi'] }, 'others', 'Waits for a review of ravi'],
  [{ is: 'merged' }, 'done', 'Merged'],
  [{ is: 'merged', at: at1312 }, 'done', 'Merged by Puffin, 13:12'],
  [{ is: 'approved', at: at1312 }, 'done', 'Approved by Puffin, 13:12'],
  [{ is: 'changed-after' }, 'you', 'Changed after Puffin approved it'],
])('%o', (status, ball, words) => {
  expect([ballOf(status), inWords(status)]).toEqual([ball, words]);
});

test('everything under "Waits for you" without a card in a chat waits in the Inbox, and nothing else does', () => {
  const source = { kind: 'pull-request' as const, url: 'https://github.com/garden/greenhouse/pull/36', repository: 'garden/greenhouse', number: 36, title: 'Click here' };
  const given = { who: ['noor'], comments: 3, checks: 1, why: 'unclear', round: 1, of: 3, agent: 'Codex', until: null, at: 5 };
  // The step of a review and of a round always has its card.
  const hasCard = ['left', 'ready', 'reviewed'];
  for (const { shape } of PullStatus.options) {
    const status = PullStatus.parse({ is: shape.is.value, ...given });
    const at = (chat: { chatId: string; turnId: null; itemId: string | null } | null, head = 'a') => waitOf({ source, status, chat, since: 5, head, problem: null, review: 'none' }, 'p');
    const wait = at(null);
    expect([status.is, wait?.group]).toEqual([status.is, ballOf(status) === 'you' && !hasCard.includes(status.is) ? status.is : undefined]);
    expect(at({ chatId: 'c', turnId: null, itemId: 'i' })).toBeNull();
    if (!wait) continue;
    expect(at({ chatId: 'c', turnId: null, itemId: null })).toEqual(wait);
    expect(wait).toMatchObject({ title: inWords(status), about: 'Pull request 36', since: 5, projectId: 'p', opens: { tabId: 'pull-request', about: source.url }, source });
    expect(at(null, 'b')!.version).not.toBe(wait.version);
  }
  const ready = (more: { blocked?: string } = {}) => waitOf({ source, status: { is: 'to-merge' }, chat: null, since: 5, head: 'a', problem: null, review: 'approved', ...more }, 'p')!;
  expect(ready()).not.toHaveProperty('blocked');
  expect(ready({ blocked: 'Not yet.' })).toMatchObject({ title: 'Cannot be merged yet', blocked: 'Not yet.', group: 'to-merge' });
  expect(ready({ blocked: 'Not yet.' }).version).not.toBe(ready().version); // The user hears it when it can be merged.
});

test('what was there before is a row of its own only while nobody approved it and others have the ball', () => {
  const before = { comments: 2, checks: 1, from: [{ author: { login: 'noor', isBot: false }, text: 'Old', url: 'u', path: null, isRequest: false }] };
  const source = { kind: 'pull-request' as const, url: 'https://github.com/garden/greenhouse/pull/36', repository: 'garden/greenhouse', number: 36, title: '' };
  const group = (status: PullStatus, review: 'none' | 'approved' = 'none') => waitOf({ source, status, chat: null, since: 5, head: 'a', problem: null, review, before }, 'p')?.group;
  expect([group({ is: 'waits-review', who: [] }), group({ is: 'waits-review', who: [] }, 'approved'), group({ is: 'changes-asked', who: [] }), group({ is: 'turn' }), group({ is: 'to-merge' }, 'approved')]).toEqual(['before', undefined, 'changes-asked', undefined, 'to-merge']);
  expect([before, { comments: 1, checks: 0 }, { comments: 0, checks: 1 }, { comments: 0, checks: 2 }].map(beforeInWords)).toEqual(['Should the agent work on 2 older comments?', 'Should the agent work on an older comment?', 'Should the agent fix a check that failed before?', 'Should the agent fix 2 checks that failed before?']);
});

test.each([
  [{ is: 'dismissed', who: 'ravi' }, 'ravi took that approval back'],
  [{ is: 'dismissed', who: null }, 'somebody took that approval back'],
  [{ is: 'not-read', who: null }, 'it is not sure whether it was taken back'],
] as const)('why Puffin stopped approving: %o', (why, words) => {
  expect(backInWords({ ...why, source: null, at: 5 })).toContain(words);
});
