import { expect, test } from 'vitest';
import type { BranchesOf, Chat } from '../../src/protocol/index.ts';
import { branchesNow, endsShort, isFinished, isOver, isTrouble, mostAbout, pullsShort, saidInFull, shownInList, usable, type BranchNow, type Pull } from '../../src/ui/chat/branch-words.ts';

type Repository = Chat['repositories'][number];
const repository = (id: string, target: string | null, branches: Repository['branches']) => ({ repositoryId: id, access: 'write', worktree: { target }, branches }) as unknown as Repository;
const branch = (more: Partial<BranchNow> = {}): BranchNow => ({ repositoryId: 'r', name: 'fix/one', isCurrent: false, base: 'main', state: 'here', isOpen: false, isOnRemote: false, remote: 'GitHub', ...more });
const pull = (state: Pull['state'], number = 44): Pull => ({ number, url: 'u', state });

test('a branch says one thing, the first that is true', () => {
  const toPush = { commit: 'c', count: 2, subjects: ['a', 'b'] };
  const all: [Partial<BranchNow>, string | null][] = [
    [{ pull: pull('merged'), state: 'gone' }, 'Merged, so nothing more goes into it'],
    [{ isMerged: true }, 'Merged, so nothing more goes into it'],
    [{ isMerged: true, state: 'gone', isCurrent: true }, 'Merged. A new message starts a new branch'],
    [{ isMerged: true, state: 'diverged', toPush }, 'Merged, so nothing more goes into it'],
    [{ state: 'gone', pull: pull('closed') }, 'Not on this computer any more'],
    [{ pull: pull('merged'), isCurrent: true }, 'Merged. A new message starts a new branch'],
    [{ pull: pull('closed'), state: 'behind' }, 'Closed, so nothing more goes into it'],
    [{ pull: pull('closed'), isCurrent: true }, 'Closed. Start something separate, or open it again on GitHub'],
    [{ state: 'behind', pull: pull('open') }, 'GitHub has newer commits'],
    [{ state: 'behind', remote: 'the remote' }, 'The remote has newer commits'],
    [{ state: 'diverged', pull: pull('open') }, 'Has other commits here than on GitHub'],
    [{ state: 'ahead', toPush, pull: pull('open') }, '2 commits not pushed yet'],
    [{}, 'No pull request yet'],
    [{ remote: null }, null],
    [{ remote: 'the remote' }, null],
    [{ pull: pull('open') }, null],
  ];
  for (const [more, says] of all) expect(mostAbout(branch(more)), JSON.stringify(more)).toBe(says);
  expect(saidInFull(branch({ pull: pull('open') }))).toBe('Pull request 44 is open');
  expect(saidInFull(branch({ pull: pull('unknown') }))).toBe('Pull request 44');
  expect(saidInFull(branch({ state: 'gone', pull: pull('closed') }))).toBe('Not on this computer any more. Pull request 44 is closed');
});

test('a mark only for what stands in the way', () => {
  expect(isTrouble(branch({ state: 'behind' }))).toBe(true);
  expect(isTrouble(branch({ state: 'behind', pull: pull('merged') }))).toBe(false);
  expect(isTrouble(branch({ state: 'gone' }))).toBe(false);
  expect(isTrouble(branch({ state: 'gone', isCurrent: true }))).toBe(true);
  // Every chat whose work is done has one of these, so the list of chats does not warn about it.
  expect([isTrouble, isOver].map((is) => is(branch({ pull: pull('merged'), isCurrent: true })))).toEqual([false, true]);
  expect(isOver(branch({ pull: pull('merged') }))).toBe(false);
});

test('one that the user merged without a pull request takes nothing more, as one that GitHub merged', () => {
  expect(isFinished(branch({ isMerged: true }))).toBe(true);
  for (const state of ['gone', 'behind', 'diverged'] as const) expect(isTrouble(branch({ state, isMerged: true, isCurrent: true })), state).toBe(false);
  const chat = (more: object) => ({ repositories: [repository('a', 'fix/one', [{ name: 'fix/one', base: 'main', ...more }])] });
  expect(branchesNow(chat({ isMerged: true }), null).rows[0]).toMatchObject({ isFinished: true, isCurrent: true });
  const place = (more: object) => ({ repositoryId: 'a', hasRemote: true, target: 'fix/one', problem: null, branches: [{ name: 'fix/one', isOfChat: true, base: 'main', state: 'here', ...more }] }) as unknown as BranchesOf;
  expect(branchesNow(chat({}), [place({ isMerged: true })]).rows[0]!.isFinished).toBe(true);
  expect(branchesNow(chat({ isMerged: true }), [place({})]).rows[0]!.isFinished).toBe(false); // New commits since then.
  expect(endsShort(branchesNow(chat({ isMerged: true }), null).rows)).toBe('merged');
  expect(endsShort(branchesNow(chat({}), null).rows)).toBe('');
});

test('pull requests in a few letters', () => {
  expect(pullsShort([undefined])).toBe('');
  expect(pullsShort([pull('open')])).toBe('#44 open');
  expect(pullsShort([pull('unknown')])).toBe('#44');
  expect(pullsShort([pull('open'), pull('open', 45), pull('merged', 46)])).toBe('2 open');
  expect(pullsShort([pull('open'), pull('merged', 46)])).toBe('#44 open');
  expect(pullsShort([pull('merged'), pull('merged', 46)])).toBe('all merged');
  expect(pullsShort([pull('merged'), pull('closed', 46)])).toBe('');
});

test('one row for a name in two repositories, the current first', () => {
  const chat = { repositories: [repository('a', 'fix/one', [{ name: 'fix/one', base: 'main' }, { name: 'fix/two', base: 'main' }]), repository('b', 'main', [{ name: 'fix/two', base: 'main', pull: { number: 3, url: 'u', seenAt: 1, endedAt: 2, wasMerged: true } }])] };
  const { rows, separateFrom } = branchesNow(chat, null);
  expect(rows.map(({ name, all, isCurrent, isFinished }) => [name, all.length, isCurrent, isFinished])).toEqual([['fix/one', 1, true, false], ['fix/two', 2, false, false]]);
  expect(rows[1]!.all[1]!.pull).toMatchObject({ state: 'merged' });
  expect(separateFrom).toBeNull();
  expect(branchesNow({ repositories: [repository('b', 'main', [{ name: 'fix/two', base: 'main' }])] }, null).separateFrom).toBe('main');
  expect(branchesNow({ repositories: [repository('b', 'main', undefined)] }, null)).toEqual({ rows: [], separateFrom: null });
});

test('what the engine says now goes before what the chat knew', () => {
  const chat = { repositories: [repository('a', 'fix/one', [{ name: 'fix/one', base: 'main' }])] };
  const place = { repositoryId: 'a', hasRemote: true, target: 'fix/one', problem: null, branches: [{ name: 'fix/one', isOfChat: true, base: 'main', isOnRemote: true, isOpen: true, isDefault: false, isShared: false, state: 'behind' as const, pull: pull('open') }] } as BranchesOf;
  expect(branchesNow(chat, [place], () => true).rows[0]!.all[0]).toMatchObject({ state: 'behind', isOpen: true, remote: 'GitHub', pull: { state: 'open' } });
  expect(branchesNow(chat, [{ ...place, hasRemote: false }]).rows[0]!.all[0]!.remote).toBeNull();
  expect(branchesNow(chat, [place], () => false).rows[0]!.all[0]!.remote).toBe('the remote');
});

test('the list shows four, and more than one finished one is one row', () => {
  const rows = (open: number, merged: number) =>
    branchesNow({ repositories: [repository('a', 'b0', [...Array.from({ length: open }, (_, at) => ({ name: `b${at}`, base: 'main' })), ...Array.from({ length: merged }, (_, at) => ({ name: `m${at}`, base: 'main', isGone: true }))])] }, null).rows;
  const seen = (open: number, merged: number) => {
    const { shown, more, isAllFinished } = shownInList(rows(open, merged));
    return [shown.length, more, isAllFinished];
  };
  expect(seen(3, 1)).toEqual([4, 0, false]);
  expect(seen(4, 1)).toEqual([5, 0, false]);
  expect(seen(3, 2)).toEqual([3, 2, true]);
  expect(seen(6, 0)).toEqual([4, 2, false]);
  expect(shownInList(rows(3, 1)).shown.at(-1)!.name).toBe('m0');
  expect(usable(rows(2, 2))).toHaveLength(2);
});

test('a merged branch of a chat that goes on with other work too does not promise a new one', () => {
  const repository = (repositoryId: string, name: string, isMerged: boolean) => ({ repositoryId, worktree: { target: name }, branches: [{ name, base: 'main', isMerged }] });
  const { rows } = branchesNow({ repositories: [repository('a', 'fix/one', true), repository('b', 'fix/two', false)] } as unknown as Parameters<typeof branchesNow>[0], null);
  expect(mostAbout(rows.find(({ name }) => name === 'fix/one')!.all[0]!)).toBe('Merged. The chat stays on it while other work of it is not merged');
});
