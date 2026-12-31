import { expect, test } from 'vitest';
import { backCommands, type OldBranches } from '../../src/protocol/index.ts';
import { afterRemoval, chosenOf, doneWords, isAllIn, keepTicks, keyOf, ownWords, removeWords, toggled, withTicks, type OldBranch, type Outcome } from '../../src/ui/chat/clean-up.ts';

const side = (digit: string, own = 0, stays: string | null = null) => ({ commit: digit.repeat(40), isIn: own === 0, own, stays });
const branch = (name: string, here: OldBranch['here'], there: OldBranch['there']): OldBranch => ({ name, last: { title: 'A title', at: 0, by: 'Robin' }, here, there });
const listOf = (...branches: OldBranch[]): OldBranches => ({ repositoryId: 'r', trunk: 'main', remote: { name: 'origin', address: 'https://example.com/a.git' }, branches, more: 0, problem: null });
const both = branch('both', side('1'), side('1'));
const own = branch('own', side('2', 2), null);
const kept = branch('open', side('3', 1, 'It is open in your folder.'), side('3', 1));
const list = listOf(both, own, kept);
const outcome = (name: string, more: Partial<Outcome> = {}): Outcome => ({ name, here: null, there: null, kept: [], problem: null, ...more });

test('a tick takes what was on screen, and what stays cannot be ticked', () => {
  const ticks = withTicks({}, list, list.branches);
  expect(chosenOf([list], ticks)).toEqual([
    {
      repositoryId: 'r',
      remote: 'origin',
      address: 'https://example.com/a.git',
      branches: [
        { name: 'both', here: { commit: both.here!.commit, isIn: true }, there: { commit: both.there!.commit, isIn: true } },
        { name: 'own', here: { commit: own.here!.commit, isIn: false }, there: null },
        { name: 'open', here: null, there: { commit: kept.there!.commit, isIn: false } },
      ],
    },
  ]);
  expect(toggled({}, list, kept, 'here')).toEqual({});
  const one = toggled({}, list, both, 'here');
  expect(Object.keys(one)).toEqual([keyOf('r', 'both', 'here')]);
  expect(toggled(one, list, both, 'here')).toEqual({});
  expect([both, own].map(isAllIn)).toEqual([true, false]);
});

test('the button says exactly what goes', () => {
  expect(removeWords(chosenOf([list], {}))).toBe('Remove branches');
  expect(removeWords(chosenOf([list], withTicks({}, list, [own])))).toBe('Remove 1 here');
  expect(removeWords(chosenOf([list], withTicks({}, list, list.branches)))).toBe('Remove 2 here and 2 on origin');
  const other = { ...listOf(both), repositoryId: 's', remote: { name: 'upstream', address: 'x' } };
  expect(removeWords(chosenOf([list, other], withTicks(withTicks({}, list, [both]), other, [both])))).toBe('Remove 2 here and 2 on the remotes');
});

test('a tick on something that changed goes away when the list comes again', () => {
  const ticks = withTicks({}, list, list.branches);
  expect(keepTicks(ticks, list)).toEqual({ ticks, changed: [] });
  const changes: [OldBranches, string[]][] = [
    [listOf({ ...both, here: side('9') }, own, kept), ['both']],
    [listOf({ ...both, there: side('1', 1) }, own, kept), ['both']],
    [listOf({ ...both, there: side('1', 0, 'A pull request is open.') }, own, kept), ['both']],
    [listOf(both, kept), ['own']],
    [{ ...list, remote: { name: 'origin', address: 'https://elsewhere.example.com/a.git' } }, ['both', 'open']],
  ];
  for (const [next, changed] of changes) expect(keepTicks(ticks, next).changed, JSON.stringify(changed)).toEqual(changed);
  // The side that did not change keeps its tick.
  expect(Object.keys(keepTicks(ticks, changes[0]![0]).ticks)).toContain(keyOf('r', 'both', 'there'));
  expect(keepTicks(ticks, { ...listOf(), repositoryId: 's' }).changed).toEqual([]);
});

test('what went leaves the list, and what was done is said', () => {
  const outcomes = [outcome('both', { here: 'removed', there: 'stays', problem: { code: 'command-failed', message: 'No.', fix: null } }), outcome('own', { here: 'removed' })];
  expect(afterRemoval(list, outcomes).branches).toEqual([{ ...both, here: null }, kept]);
  const chosen = chosenOf([list], withTicks({}, list, list.branches));
  expect(doneWords(chosen, outcomes.map((one) => ({ ...one, repositoryId: 'r' })))).toBe('Removed 2 here. 1 branch did not go as asked. The list says why.');
  expect(doneWords(chosen, [{ ...outcome('both', { there: 'removed' }), repositoryId: 'r' }])).toBe('Removed 1 on origin.');
  expect(doneWords(chosen, [{ ...outcomes[0]!, here: 'stays', repositoryId: 'r' }])).toBe('Nothing was removed. 1 branch did not go as asked. The list says why.');
});

test('the command that brings a branch back is safe to paste', () => {
  expect(backCommands('try/lines', ['refs/puffin/removed/try/lines'], false)).toEqual(['git branch try/lines refs/puffin/removed/try/lines']);
  expect(backCommands('a;rm', ['refs/puffin/removed/a;rm'], false)).toEqual(["git branch 'a;rm' 'refs/puffin/removed/a;rm'"]);
  expect(backCommands("it's", ['r'], false)).toEqual(["git branch 'it'\\''s' r"]);
  expect(backCommands('x', ['one', 'two'], true)).toEqual(['git branch x-removed one', 'git branch x-removed-2 two']);
  expect(backCommands('-x', ['r'], false)).toEqual(["git update-ref refs/heads/-x r ''"]);
  // A shell reads "=name" as a program.
  expect(backCommands('=x', ['r'], false)).toEqual(["git branch '=x' r"]);
});

test('how much the default branch does not have', () => {
  expect(ownWords(both, 'main', 'origin')).toBeNull();
  expect(ownWords(own, 'main', 'origin')).toBe('2 commits that main does not have');
  expect(ownWords(branch('x', side('1', 1), side('2', 3)), 'main', 'origin')).toBe('1 commit here and 3 commits on origin that main does not have');
  expect(ownWords(branch('x', { ...side('1', 1), own: null }, null), 'main', 'origin')).toBe('Has commits that main does not have');
});
