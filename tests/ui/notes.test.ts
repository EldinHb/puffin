import { expect, test } from 'vitest';
import { ChangedRepository, Chat, Repository } from '../../src/protocol/index.ts';
import { notesOn } from '../../src/ui/chat/notes.ts';
import { limitChoices, raised } from '../../src/ui/chat/limit.ts';

const repository = (id: string, more: Partial<Repository> = {}) => Repository.parse({ id, name: id, folder: `/work/${id}`, ...more });
const changed = (repositoryId: string, more: Partial<ChangedRepository> = {}) => ChangedRepository.parse({ repositoryId, files: [], tests: null, gaps: [], accepted: null, ...more });
const chat = (...copies: { id: string; uncommitted?: number; missing?: string[] }[]) =>
  Chat.parse({
    id: 'c', projectId: 'p', title: 'A', agentId: 'a', modelId: 'm', effortId: null, createdAt: 1, updatedAt: 1, worksInFolder: false,
    repositories: copies.map(({ id, uncommitted = 0, missing = [] }) => ({ repositoryId: id, access: 'change', worktree: { folder: '/c', top: '/c', branch: 'b', target: 'main', uncommitted, missing, isReady: true } })),
  });
const failed = { command: 'npm test', state: 'failed', output: '' } as const;
const passed = { ...failed, state: 'passed' } as const;

test('nothing to say about a job where nothing is missing', () => {
  const notes = notesOn({ repositories: [changed('web', { tests: passed })] }, chat({ id: 'web', missing: ['.env', 'node_modules/'] }), [repository('web', { test: 'npm test' })], false);
  expect(notes).toEqual({ own: new Map([['web', []]]), common: [], settingsOf: null });
});

test('what differs stands with its repository, the rest is said once', () => {
  const { own, common, settingsOf } = notesOn(
    { repositories: [changed('web', { tests: failed, gaps: ['submodules'] }), changed('api', { tests: passed, gaps: ['submodules'] })] },
    chat({ id: 'web', missing: ['.env'] }, { id: 'api', missing: ['.env'], uncommitted: 1 }),
    [repository('web', { test: 'x' }), repository('api', { test: 'x' })],
    false,
  );
  expect(common).toEqual(['The agent worked without your uncommitted changes: 1 in api.', 'Accept leaves out changes inside submodules.']);
  expect(own.get('web')).toEqual(['The tests ran without .env, because git leaves it out of a copy.']);
  expect(own.get('api')).toEqual([]);
  expect(settingsOf).toBe('web');
});

test('what the engine leaves out is said in its own words, with the repository it is about', () => {
  const leftOut = 'Left out, because only the setup changed it: package-lock.json.';
  const all = [repository('web', { test: 'x' }), repository('api', { test: 'x' })];
  const of = (...notes: (string[] | undefined)[]) =>
    notesOn({ repositories: notes.map((one, at) => changed(all[at]!.id, { tests: passed, notes: one })) }, chat({ id: 'web' }, { id: 'api' }), all, false);
  expect(of([leftOut], undefined)).toMatchObject({ own: new Map([['web', [leftOut]], ['api', []]]), common: [] });
  expect(of([leftOut], [leftOut])).toMatchObject({ own: new Map([['web', []], ['api', []]]), common: [leftOut] });
});

test('one uncommitted change is not counted', () => {
  const of = (uncommitted: number) => notesOn({ repositories: [changed('web', { tests: passed })] }, chat({ id: 'web', uncommitted }), [repository('web', { test: 'x' })], false).common;
  expect([1, 3].map(of)).toEqual([['The agent worked without your uncommitted change.'], ['The agent worked without your 3 uncommitted changes.']]);
});

test('what the settings take care of by now is not missing', () => {
  const notes = notesOn({ repositories: [changed('web', { tests: failed })] }, chat({ id: 'web', missing: ['.env', 'node_modules/'] }), [repository('web', { test: 'x', setup: 'npm ci', copies: ['.env'] })], false);
  expect(notes.own.get('web')).toEqual([]);
});

test('the limit that is proposed is always more than was used', () => {
  expect([{ limit: 5, used: 5.2 }, { limit: 5, used: 10 }, { limit: 2, used: 13.1 }].map(raised)).toEqual([10, 15, 17]);
  expect(limitChoices(15, 6, null).filter(({ cannot }) => !cannot).map(({ limit }) => limit)).toEqual([10, 15, 25, null]);
  expect(limitChoices(null, 11, null, 15).filter(({ cannot }) => !cannot).map(({ limit }) => limit)).toEqual([15, 25, null]);
  expect(limitChoices(5, 0, 'No price')).toEqual([{ limit: null, isNow: true, cannot: null }]);
});
