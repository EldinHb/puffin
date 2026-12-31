import { expect, test, vi } from 'vitest';
import type { OldBranches, Result } from '../../src/protocol/index.ts';

const engine = vi.hoisted(() => ({
  /** The loads that are not answered yet. */
  loads: [] as ((list: OldBranches) => void)[],
  removal: null as Result<'removeBranches'> | null,
}));
vi.mock('../../src/ui/client.ts', () => ({
  engineState: () => ({ chats: new Map(['a', 'b', 'c'].map((id) => [id, { chat: { repositories: [{ repositoryId: 'r' }] } }])) }),
  onBack: () => {},
  request: (method: string) => (method === 'loadOldBranches' ? new Promise((done) => engine.loads.push(done)) : Promise.resolve(engine.removal)),
}));
vi.mock('../../src/ui/chat/branches.ts', () => ({ lookAtBranches: () => Promise.resolve() }));
vi.mock('../../src/ui/shell/state.ts', () => ({ showSnack: () => {} }));

const { askToRemove, cleaning, closeCleanUp, openCleanUp, remove, toggleTick } = await import('../../src/ui/chat/cleaning.ts');
const { keyOf } = await import('../../src/ui/chat/clean-up.ts');

const side = (digit: string, own = 0) => ({ commit: digit.repeat(40), isIn: own === 0, own, stays: null });
const listOf = (here: string, there: string, own = 0): OldBranches => ({
  repositoryId: 'r',
  trunk: 'main',
  remote: { name: 'origin', address: 'https://example.com/a.git' },
  branches: [{ name: 'fix', last: { title: 'A title', at: 1, by: 'Robin' }, here: side(here, own), there: side(there, own) }],
  more: 0,
  problem: null,
});
const answer = async (list: OldBranches) => {
  engine.loads.splice(0).forEach((done) => done(list));
  await new Promise((done) => setTimeout(done));
};
const ticked = (chatId: string) => (['here', 'there'] as const).filter((place) => cleaning.get()[chatId]!.ticks[keyOf('r', 'fix', place)]);
const wanted = { repositoryId: 'r', name: 'fix' };

test('a wanted branch is ticked from what the remote says now, not from an older list', async () => {
  openCleanUp('a');
  await answer(listOf('1', '1'));
  closeCleanUp('a');
  openCleanUp('a', wanted);
  expect(cleaning.get().a!.repositories.r!.list).toBeUndefined();
  await answer(listOf('2', '2'));
  expect(ticked('a')).toEqual(['here', 'there']);
  expect(cleaning.get().a!.ticks[keyOf('r', 'fix', 'here')]!.commit).toBe('2'.repeat(40));
});

test('a tick on a branch that changed does not come back by itself', async () => {
  openCleanUp('b', wanted);
  await answer(listOf('1', '1'));
  openCleanUp('b', wanted);
  await answer(listOf('1', '3'));
  expect(ticked('b')).toEqual(['here']);
  expect(cleaning.get().b!.changed).toEqual(['fix']);
});

test('the commits of an earlier removal of the same branch stay recoverable', async () => {
  openCleanUp('c');
  await answer(listOf('1', '2', 1));
  for (const place of ['here', 'there'] as const) {
    const list = cleaning.get().c!.repositories.r!.list!;
    toggleTick('c', list, list.branches[0]!, place);
    askToRemove('c');
    const gone = { here: null, there: null, [place]: 'removed' as const };
    engine.removal = { branches: [{ name: 'fix', ...gone, kept: [`refs/puffin/removed/${place}`], problem: null }] };
    await remove('c');
  }
  expect(cleaning.get().c!.kept[0]!.commands).toEqual(['git branch fix refs/puffin/removed/here', 'git branch fix-2 refs/puffin/removed/there']);
});
