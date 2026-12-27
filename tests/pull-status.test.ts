import { expect, test } from 'vitest';
import { ballOf, inWords, type PullStatus } from '../src/plugins/git/pull-status.ts';

test.each<[PullStatus, string, string]>([
  [{ is: 'left', who: ['noor'] }, 'you', 'noor and the agent do not agree'],
  [{ is: 'left', who: ['a', 'b', 'c', 'd'] }, 'you', 'a, b and 2 others and the agent do not agree'],
  [{ is: 'ready' }, 'you', 'Ready to push and answer'],
  [{ is: 'reviewed', comments: 2 }, 'you', 'Reviewed. 2 comments'],
  [{ is: 'reviewed', comments: 0 }, 'you', 'Reviewed. Nothing found'],
  [{ is: 'before', comments: 3, checks: 1 }, 'you', '3 comments were there before'],
  [{ is: 'before', comments: 0, checks: 1 }, 'you', 'A check had failed before'],
  [{ is: 'works', comments: 2, who: ['tom'], checks: 0, round: 1, of: 3 }, 'agent', 'Works on 2 comments of tom, round 1 of 3'],
  [{ is: 'works', comments: 0, who: [], checks: 1, round: 2, of: 3 }, 'agent', 'Fixes a failed check, round 2 of 3'],
  [{ is: 'works', comments: 1, who: ['tom', 'noor'], checks: 2, round: 3, of: 3 }, 'agent', 'Works on 1 comment of tom and noor and 2 failed checks, round 3 of 3'],
  [{ is: 'paused' }, 'agent', 'Paused'],
  [{ is: 'waits-review', who: ['ravi'] }, 'others', 'Waits for a review of ravi'],
  [{ is: 'merged' }, 'done', 'Merged'],
])('%o', (status, ball, words) => {
  expect([ballOf(status), inWords(status)]).toEqual([ball, words]);
});
