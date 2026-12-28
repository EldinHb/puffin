import { expect, test } from 'vitest';
import type { BranchesOf, Chat, ResultItem } from '../../src/protocol/index.ts';
import { waysFor } from '../../src/ui/chat/ways.ts';

type Branch = BranchesOf['branches'][number];
const branch = (name: string, more: Partial<Branch> = {}): Branch => ({ name, isOfChat: false, base: null, isOnRemote: false, isOpen: false, isDefault: false, isShared: false, state: 'here', ...more });
const MAIN = branch('main', { isDefault: true, isShared: true });
const pull = (state: 'open' | 'merged' | 'closed' | 'unknown') => ({ number: 83, url: 'u', state });
const mine = (more: Partial<Branch> = {}) => branch('fix/one', { isOfChat: true, ...more });

interface Place { target: string | null; branches?: Branch[]; hasRemote?: boolean }
function ways(...places: Place[]) {
  const ids = places.map((_, at) => `r${at}`);
  return waysFor(
    { repositories: ids.map((repositoryId) => ({ repositoryId, accepted: null })) } as unknown as ResultItem,
    { repositories: places.map(({ target }, at) => ({ repositoryId: ids[at]!, worktree: { target } })) } as unknown as Chat,
    places.flatMap(({ target, branches, hasRemote = true }, at) => (branches ? [{ repositoryId: ids[at]!, target, hasRemote, branches, problem: null }] : [])),
  );
}

test('work for a shared branch goes into a new one, but only where there is a remote', () => {
  expect(ways({ target: 'main', branches: [MAIN] })).toMatchObject({ first: 'new', target: 'main', buildsOn: [] });
  expect(ways({ target: 'develop', branches: [branch('develop', { isShared: true }), MAIN] }).first).toBe('new');
  expect(ways({ target: 'main', branches: [MAIN], hasRemote: false }).first).toBe('into');
  expect(ways({ target: 'main', branches: [mine(), MAIN], hasRemote: false }).first).toBe('new'); // The user began something separate.
  expect(ways({ target: 'main' }).first).toBe('into'); // Puffin does not know.
  expect(ways({ target: null, branches: [MAIN] }).first).toBe('new'); // Accept has no other place.
});

test('work on a branch of the user or of the chat goes into that one', () => {
  expect(ways({ target: 'fix/mine', branches: [branch('fix/mine', { isOpen: true, pull: pull('open') }), MAIN] })).toMatchObject({ first: 'into', buildsOn: [], about: 'fix/mine belongs to pull request 83.' });
  expect(ways({ target: 'fix/one', branches: [mine(), branch('fix/two', { isOfChat: true }), MAIN] })).toMatchObject({ first: 'into', target: 'fix/one', buildsOn: ['fix/one'], others: ['fix/two'], main: 'main', about: null });
  // Also when somebody gave it a name that people share.
  expect(ways({ target: 'develop', branches: [branch('develop', { isShared: true, isOfChat: true }), MAIN] }).first).toBe('into');
});

test('a branch that takes nothing more is not offered', () => {
  expect(ways({ target: 'fix/one', branches: [mine({ pull: pull('merged') }), MAIN] })).toMatchObject({ first: 'main', main: 'main', about: expect.stringContaining('Pull request 83 of fix/one is merged already') as string });
  expect(ways({ target: 'fix/one', branches: [mine({ isMerged: true }), MAIN] })).toMatchObject({ first: 'main', about: 'fix/one is merged into the default branch already, so this work needs a new branch.' });
  expect(ways({ target: 'fix/two', branches: [branch('fix/two', { isOfChat: true }), mine({ isMerged: true }), MAIN] }).others).toEqual([]);
  for (const more of [{ pull: pull('closed') }, { state: 'gone' }, { state: 'behind' }, { state: 'diverged' }] as const) {
    expect(ways({ target: 'fix/one', branches: [mine(more), MAIN] }).first, JSON.stringify(more)).toBe('choose');
    expect(ways({ target: 'fix/two', branches: [branch('fix/two', { isOfChat: true }), mine(more), MAIN] }).others, JSON.stringify(more)).toEqual([]);
  }
  expect(ways({ target: 'fix/two', branches: [branch('fix/two', { isOfChat: true }), mine({ pull: pull('merged') }), MAIN] }).others).toEqual([]);
  expect(ways({ target: 'fix/one', branches: [mine({ pull: pull('unknown'), state: 'ahead' }), MAIN] }).first).toBe('into');
});

test('with two repositories one main button is right for both', () => {
  const one = { target: 'fix/one', branches: [mine(), branch('fix/two', { isOfChat: true }), MAIN] };
  expect(ways(one, one)).toMatchObject({ first: 'into', target: 'fix/one', others: ['fix/two'] });
  expect(ways(one, { target: 'fix/one', branches: [mine(), MAIN] }).others).toEqual([]);
  // The second one would go into main, so all goes into a new one, which says whose commits it has.
  expect(ways(one, { target: 'main', branches: [MAIN] })).toMatchObject({ first: 'new', target: null, buildsOn: ['fix/one'] });
});

test('a character in a name that hides shows in what is said, and the name itself stays as git has it', () => {
  const name = 'fix/\u202Eeno';
  const { about, target } = ways({ target: name, branches: [branch(name, { isOfChat: true, state: 'gone' }), MAIN] });
  expect(about).toBe('The branch fix/⟨U+202E⟩eno is not there any more.');
  expect(target).toBe(name);
});
