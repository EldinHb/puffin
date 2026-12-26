import { beforeAll, expect, test, vi } from 'vitest';
import { Agent, emptyState, nextState, ResultItem, Task, type ChatState, type Item, type Team } from '../../src/protocol/index.ts';
import { lookOf } from '../../src/ui/team/members.ts';
import { redBefore, reviewWaits, teamNotes } from '../../src/ui/team/notes.ts';
import { otherwise, unpriced, whyNotMode, withAgent, type Choice } from '../../src/ui/team/plan.ts';
import { aChat, aTurn } from '../records.ts';

let boardOf: typeof import('../../src/ui/plugins/board/cards.ts').boardOf;
beforeAll(async () => {
  vi.stubGlobal('window', { puffin: { listen: () => {} } });
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });
  vi.stubGlobal('addEventListener', () => {});
  ({ boardOf } = await import('../../src/ui/plugins/board/cards.ts'));
});

const mode = (kind: 'ask' | 'edits' | 'auto', more = {}) => ({ id: kind, name: { ask: 'Careful', edits: 'Edits', auto: 'Auto' }[kind], kind, description: '', ...more });
const agent = (id: string, more: object) => Agent.parse({ id, name: id, defaultModelId: null, problem: null, ...more });
const model = (id: string, more = {}) => ({ id, name: id, efforts: [{ id: 'low', name: 'Low' }], defaultEffortId: 'low', ...more });
const one = agent('One', { models: [model('m')], modes: [mode('ask'), mode('edits'), mode('auto', { notForWorkers: 'It would judge wrong.' })] });
const two = agent('Two', { models: [model('n', { hasPrice: false, efforts: [], defaultEffortId: null })], modes: [mode('ask'), mode('auto')] });
const given = (name: string, { id, models }: Agent): Choice => ({ name, agentId: id, modelId: models[0]!.id, effortId: 'low' });

test('a way of asking is there as soon as one worker can have it, and who gets something else is named', () => {
  expect(whyNotMode([one, two], [given('B', two)], 'edits')).toBe('None of these agents can work in this way.');
  expect(whyNotMode([one, two], [given('A', one), given('B', two)], 'edits')).toBeNull();
  expect(otherwise([one, two], [given('A', one), given('B', two)], 'edits')).toEqual(['B works in Careful, because Two has no Accept edits here.']);
});

test('another agent brings a model and an effort of its own, and says when a limit does not count it', () => {
  const next = withAgent(given('A', one), two);
  expect(next).toEqual({ name: 'A', agentId: 'Two', modelId: 'n', effortId: null });
  expect(unpriced([one, two], [next, given('B', one)])).toBe('The limit does not count A, because Puffin does not know what that model costs.');
  expect(unpriced([one, two], [given('B', one)])).toBeNull();
});

test('a name gives a picture, and two beside each other differ in shape', () => {
  expect([lookOf('Backend', 0, false), lookOf('Interface', 1, false), lookOf('Someone', 2, false), lookOf('Reviewer', 0, true)]).toEqual([
    { shape: 'b', icon: 'database' }, { shape: 'c', icon: 'web' }, { shape: 'b', icon: 'build' }, { shape: 'd', icon: 'rule' },
  ]);
});

const DAY = 24 * 60 * 60 * 1000;
const task = (id: string, more: Partial<Task> = {}) =>
  Task.parse({ id, chatId: 'lead', workerId: 'w', number: 1, title: id, text: '', after: [], isReview: false, createdAt: 1, startedAt: 1, question: null, handedInAt: null, summary: null, check: null, changes: [], takenInAt: null, findings: [], reviewedAt: null, droppedAt: null, ...more });
const result = (state: ResultItem['state']) => ResultItem.parse({ id: 'res', chatId: 'lead', turnId: 't', number: 2, createdAt: 2, kind: 'result', repositories: [], state, problem: null, canBringBack: false });
const stateWith = (state: Team['state'], tasks: Task[], items: Item[] = []) =>
  nextState(emptyState, { type: 'welcome', seq: 0, snapshot: {
    projects: [], repositories: [], agents: [], plugins: [], prompts: [], lowRoom: null, tasks, items,
    chats: [aChat('lead', 'p', { team: { itemId: 'card', state, problem: null, messages: 0 } })],
    workers: [aChat('w', 'p', { lead: { chatId: 'lead', itemId: 'card', name: 'Backend', isReviewer: false, taskId: null } })],
    turns: [aTurn('t', 'lead')],
  } });

test('the board: what waits to be accepted needs the user, accepted leaves after a week, thrown away at once', () => {
  const tasks = [task('links', { takenInAt: 3 })];
  const at = (state: ResultItem['state'], now: number) => boardOf(stateWith('done', tasks, [result(state)]), 'p', now).map(({ text, asks }) => [text, asks?.itemId]);
  expect(at('open', 30 * DAY)).toEqual([['Ready to accept', 'res']]);
  expect(boardOf(stateWith('done', tasks, [{ ...result('accepted'), acceptedAt: 5 * DAY }]), 'p', 11 * DAY)).toHaveLength(1); // Accepted long after it came in.
  expect(at('accepted', 6 * DAY)).toEqual([['Accepted', undefined]]);
  expect(at('accepted', 8 * DAY)).toEqual([]);
  expect(at('thrown-away', DAY)).toEqual([]);
  expect(boardOf(stateWith('done', tasks), 'another', DAY)).toEqual([]);
});

test('tests that failed before are named, and apart from those that maybe fail in a new way', () => {
  const said = (repositories: string[], team: Partial<Team>) =>
    redBefore({ chat: aChat('lead', 'p', { repositories: repositories.map((repositoryId) => ({ repositoryId, access: 'change', worktree: null })), team: { itemId: 'card', state: 'done', problem: null, messages: 0, ...team } }), team: null, turns: [], items: [] } as unknown as ChatState, [{ id: 'w', name: 'web' }, { id: 'a', name: 'api' }]);
  expect(said(['w'], {})).toBeNull();
  expect(said(['w'], { testsFailAlready: ['w'] })).toBe('The tests also fail without the work of the team, so they held no task back.');
  expect(said(['w'], { testsFailAlready: ['w'], testsMayFailAnew: ['w'] })).toBe('The tests failed before the team began, and maybe fail in a new way now. Look at what they say.');
  expect(said(['w', 'a'], { testsFailAlready: ['w', 'a'], testsMayFailAnew: ['a'] })).toBe(
    'The tests of web also fail without the work of the team, so they held no task back. The tests of api failed before the team began, and maybe fail in a new way now. Look at what they say.',
  );
});

test('in the chat of a review, a team at work says that the review waits for it', () => {
  const said = (state: Team['state'], isOfOthers: boolean, items: object[] = []) =>
    reviewWaits({ chat: aChat('lead', 'p', { repositories: [{ repositoryId: 'w', access: 'read', worktree: null, ...(isOfOthers && { ofOthers: { commit: 'a', base: 'b' } }) }], team: { itemId: 'card', state, problem: null, messages: 0 } }), items: items as Item[] });
  expect(said('working', true)).toBe('A review to post waits until the team is done.');
  expect(said('working', true, [{ kind: 'review', state: 'dropped' }])).toBe('A review to post waits until the team is done.');
  expect(said('working', true, [{ kind: 'review', state: 'open' }])).toBeNull();
  expect(said('done', true)).toBeNull();
  expect(said('working', false)).toBeNull();
});

test('a result of a team says what is not in it, not reviewed, and still open', () => {
  const notes = (state: Team['state'], ...tasks: Task[]) => teamNotes(stateWith(state, tasks).chats.get('lead')!);
  const review = task('review', { isReview: true, number: 9 });
  expect(notes('stopped', task('links', { takenInAt: 3 }), task('button', { number: 2 }), review)).toEqual([
    'Not in here yet: “button”. Accept ends the team, so that will not be done.', 'No other agent has reviewed all of this.',
  ]);
  const found = [{ text: 'It still works', round: 2, isSolved: false }];
  expect(notes('done', task('links', { takenInAt: 3, reviewedAt: 4, findings: found }), review)).toEqual(['The reviewer found something that is still open: “It still works”.']);
  expect(notes('done', task('links', { takenInAt: 3 }))).toEqual([]);
});
