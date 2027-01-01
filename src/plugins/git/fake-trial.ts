import type { Host } from '../../plugin-api/index.ts';
import { SafeRules } from './contract.ts';
import type { Facts } from './pull-facts.ts';
import type { Known, Tried } from './rules.ts';
import { summed } from './trial.ts';

const DAY = 24 * 60 * 60_000;

/** What came in, in the last days, and what the user did with it. The newest is in the list of all too, so it is the same one there. */
const CAME: { number: number; title: string; by: string; lines: number; path: string; comments?: number; you: 'approved' | 'changes-asked' | null }[] = [
  { number: 39, title: 'Say thank you in the footer', by: 'mila', lines: 6, path: 'locales/en.json', you: null },
  { number: 30, title: 'Explain the frost warning', by: 'noor', lines: 48, path: 'docs/frost.md', you: 'approved' },
  { number: 29, title: 'Test gardens without a sensor', by: 'ravi', lines: 86, path: 'tests/sensor.test.ts', you: 'approved' },
  { number: 28, title: 'Faster start of the page', by: 'ravi', lines: 64, path: 'src/start.ts', you: 'approved' },
  { number: 27, title: 'Dutch words for the settings', by: 'mila', lines: 71, path: 'locales/nl.json', you: 'approved' },
  { number: 26, title: 'Say how to set up the database', by: 'tom', lines: 22, path: 'docs/setup/database.md', you: 'changes-asked' },
  { number: 25, title: 'Move the watering plan', by: 'ravi', lines: 612, path: 'src/watering/plan.ts', comments: 4, you: 'changes-asked' },
  { number: 24, title: 'Run the checks at night', by: 'tom', lines: 9, path: '.github/workflows/night.yml', you: 'approved' },
  { number: 23, title: 'Explain the colours', by: 'mila', lines: 15, path: 'docs/colours.md', you: 'approved' },
  { number: 22, title: 'Words for the start page', by: 'jonas', lines: 6, path: 'locales/en.json', you: 'approved' },
];

/** Plays the trial: the pull requests are made up, and the rules work on them as on real ones. */
export function fakeTrial(host: Host, me: string) {
  const began = Date.now();
  const known: Known = { login: me, approved: ['mila', 'noor', 'ravi', 'tom'].map((login) => ({ login, at: began - 40 * DAY, url: `before-${login}` })) };
  const cameTo = (repositoryId: string) => CAME.map(({ number, title, by, lines, path, comments = 0, you }, index): Tried => {
    const at = began - (index + 1) * 0.9 * DAY;
    const url = `https://example.com/garden/greenhouse/pull/${number}`;
    const commit = `${number}c0ffee`;
    const facts: Facts = {
      repository: 'garden/greenhouse', number, url, title, author: { login: by, isBot: false }, isMine: false, isDraft: false, createdAt: at, updatedAt: at, branch: `work-${number}`, base: 'main', trunk: 'main', deletesBranch: false, head: commit, from: 'garden/greenhouse', lines: { added: lines, removed: 0 }, files: 1,
      review: 'asked', checks: 'passed', hasRun: true, checkCounts: { passed: 12, running: 0, failed: 0 }, needsReview: true, failedChecks: '', openThreads: 0, hasMoreThreads: false, asked: [me], asksYou: true, yours: null, verdicts: [], hasMoreVerdicts: false, mergesItself: false, auto: null,
    };
    return {
      url, repositoryId, number, title, author: facts.author, state: you === 'approved' ? 'merged' : 'open', isAsked: false,
      looks: [{
        commit, at, said: { isClean: comments === 0, comments }, facts, settledAt: at, hasActed: you !== null, you,
        files: [{ path, oldPath: path, mode: '100644', oldMode: '100644', added: lines, removed: 0, isInLfs: false, sign: null }],
        accounts: { commits: [{ commit, author: by, committer: by, isSigned: true }], hasMore: false, pushes: [{ commit, by, at }] },
      }],
    };
  });
  const rulesOf = (repositoryId: string) => SafeRules.parse(host.store.get(`rules:${repositoryId}`) ?? {});
  return {
    value: ({ repositoryId }: { repositoryId: string }) => summed(cameTo(repositoryId), rulesOf(repositoryId), known),
    set: (repositoryId: string, change: Partial<SafeRules>) => host.store.write({ [`rules:${repositoryId}`]: { ...rulesOf(repositoryId), ...change } }),
  };
}
