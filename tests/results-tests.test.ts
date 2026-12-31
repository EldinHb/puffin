import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import type { Copies, Finished } from '../src/engine/copies.ts';
import { Results } from '../src/engine/results.ts';
import { Store } from '../src/engine/store.ts';
import type { ResultItem } from '../src/protocol/index.ts';
import { eventually } from './engine-client.ts';
import { aChat, aProject, aRepository, aTurn } from './records.ts';

// What the tests of a result write down, when Puffin changes the copies at the very moment that they end.

const room = mkdtempSync(join(tmpdir(), 'puffin-results-'));
afterEach(() => rmSync(room, { recursive: true, force: true }));

test('tests that ended just before the card became another one say nothing about the new one', async () => {
  const store = new Store(room);
  store.putProject(aProject('p'));
  store.putRepository(aRepository('p', { test: 'npm test' }));
  const worktree = { folder: room, top: room, branch: 'puffin/c', target: 'main', uncommitted: 0, missing: [], kept: [], identity: '', isReady: true };
  store.putChat(aChat('c', 'p', { worksInFolder: false, repositories: [{ repositoryId: 'p', access: 'change', worktree }] }));
  store.putTurn(aTurn('t', 'c'));
  const changed = (path: string) => ({ repositoryId: 'p', files: [{ path, change: 'added' as const, added: 1, removed: 0 }], gaps: [], skippedHooks: [] });
  store.putItem({ id: 'r', chatId: 'c', turnId: 't', number: 1, createdAt: 1, kind: 'result', repositories: [{ ...changed('one.txt'), message: '', tests: null, accepted: null }], state: 'open', problem: null, canBringBack: false });
  const card = () => store.item('r') as ResultItem;

  // Each look at how the tests left the copy waits until the test lets it go.
  const looks: ((tree: string) => void)[] = [];
  const made: Finished = { repositories: [{ ...changed('two.txt'), message: null }], isNew: true, leftOut: [], unsaid: [], branches: [], kept: [] };
  const copies: Partial<Copies> = {
    checkFinished: () => Promise.resolve(),
    finish: () => Promise.resolve(made),
    run: () => Promise.resolve({ hasWorked: true, output: 'ok' }),
    trees: () => new Promise((resolve) => looks.push((tree) => resolve([{ repositoryId: 'p', tree }]))),
  };
  const results = new Results(store, copies as Copies);

  results.test('c', true);
  await eventually(() => expect(looks).toHaveLength(1));
  await results.lookAgain({ chatId: 'c', turnId: 't', itemId: 'r' });
  await eventually(() => expect(looks).toHaveLength(2));
  looks[0]!('of the old card');
  await new Promise((resolve) => setImmediate(resolve));
  expect([card().repositories[0]!.tests?.state, card().asTested]).toEqual(['running', undefined]);
  looks[1]!('of the new card');
  await eventually(() => expect(card().asTested).toEqual([{ repositoryId: 'p', tree: 'of the new card' }]));
  expect(card().repositories[0]!.tests?.state).toBe('passed');
  store.close();
});
