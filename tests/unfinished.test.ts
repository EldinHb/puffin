import { expect, test } from 'vitest';
import { ResultItem, Turn, unfinishedTurn, type Chat, type ChatState, type Item } from '../src/protocol/index.ts';
import { aChat, aTurn } from './records.ts';

// Which turn Continue goes on with. The engine and the window both ask `unfinishedTurn`.

const stopped = { state: 'stopped', stoppedBy: 'user' } as const;
const failed = { state: 'failed', problem: { code: 'agent-failed', message: 'It lost its connection.', fix: null } } as const;
const atLimit = { state: 'failed', problem: { code: 'agent-at-limit', message: 'At its limit.', fix: null } } as const;

const words = (turnId: string): Item => ({ id: `words-${turnId}`, chatId: 'c', turnId, number: 1, createdAt: 1, kind: 'text', from: 'user', text: 'Why is that?' });
const said = (turnId: string): Item => ({ id: `said-${turnId}`, chatId: 'c', turnId, number: 2, createdAt: 1, kind: 'text', from: 'agent', text: 'So.' });
const result = (turnId: string): Item => ({ id: `result-${turnId}`, chatId: 'c', turnId, number: 3, createdAt: 1, kind: 'result', repositories: [], state: 'open', problem: null, canBringBack: false });

/** A turn that began with a message, unless `more` says that it went on. */
type Given = Partial<Turn> & { items?: ((turnId: string) => Item)[] };

function chatOf(turns: Given[], chat: Partial<Chat> = {}, more: Item[] = []): Pick<ChatState, 'chat' | 'turns' | 'items'> {
  const all = turns.map(({ items, ...turn }, index) => ({ turn: aTurn(`t${index + 1}`, 'c', { number: index + 1, ...turn }), items: items ?? (turn.continues ? [said] : [words, said]) }));
  return { chat: aChat('c', 'p', chat), turns: all.map(({ turn }) => turn), items: [...all.flatMap(({ turn, items }) => items.map((item) => item(turn.id))), ...more] };
}
const goesOnWith = (...given: Parameters<typeof chatOf>) => unfinishedTurn(chatOf(...given))?.id ?? null;

test('the last turn when it was stopped or failed', () => {
  expect([goesOnWith([stopped]), goesOnWith([failed]), goesOnWith([{ state: 'stopped', stoppedBy: 'engine' }])]).toEqual(['t1', 't1', 't1']);
  expect([goesOnWith([]), goesOnWith([{}]), goesOnWith([stopped, { state: 'working' }])]).toEqual([null, null, null]);
});

test('an earlier one while the chat only answered since', () => {
  expect(goesOnWith([stopped, {}])).toBe('t1');
  expect(goesOnWith([failed, {}, {}])).toBe('t1');
  // The newest of those that did not finish.
  expect(goesOnWith([stopped, {}, failed, {}])).toBe('t3');
});

test('not once something went on or made something', () => {
  expect(goesOnWith([stopped, {}, { items: [words, result] }, {}])).toBeNull();
  expect(goesOnWith([stopped, { continues: 't1' }, {}])).toBeNull();
  // A Continue from before `continues` was written down has no words of the user, and nor does work on a team's news.
  expect(goesOnWith([stopped, { items: [said] }, {}])).toBeNull();
  expect(goesOnWith([stopped, { startedBy: 'team' }, {}])).toBeNull();
  // With words that the agent took while it went on.
  expect(goesOnWith([stopped, { continues: 't1', items: [said, words] }])).toBeNull();
  // A Continue that was stopped is what to go on with.
  expect(goesOnWith([stopped, {}, { ...stopped, continues: 't1' }, {}])).toBe('t3');
});

test('a team that began since takes its place, and one that was not started does not', () => {
  const team = (isStarted: boolean) => (turnId: string): Item => ({ id: 'team', chatId: 'c', turnId, number: 3, createdAt: 1, kind: 'team', note: '', workers: [], tasks: [], withoutAgents: [], mode: 'edits', suggestedLimit: 10, state: 'answered', answer: { isStarted, text: null } });
  expect(goesOnWith([stopped, { items: [words, team(true)] }])).toBeNull();
  expect(goesOnWith([stopped, { items: [words, team(false)] }])).toBe('t1');
});

test('a result of the stopped turn itself, or of one before it, takes nothing away', () => {
  expect(goesOnWith([{ items: [words, result] }, { ...stopped, items: [words, result] }, {}])).toBe('t2');
});

test('nothing after the user dismissed it, until another one stops', () => {
  const dismissed = { ...stopped, continueDismissed: true };
  expect(goesOnWith([dismissed, {}])).toBeNull();
  // Not an older one instead.
  expect(goesOnWith([stopped, dismissed])).toBeNull();
  expect(goesOnWith([dismissed, {}, stopped, {}])).toBe('t3');
  // Each keeps its own, also when the later one is taken away again.
  expect(goesOnWith([dismissed, {}, dismissed])).toBeNull();
  expect(goesOnWith([dismissed, {}])).toBeNull();
});

test('a limit keeps its own way on', () => {
  const byLimit = { state: 'stopped', stoppedBy: 'limit' } as const;
  expect([goesOnWith([byLimit]), goesOnWith([atLimit])]).toEqual([null, null]);
  // Once the chat went on past it, that way is gone.
  expect([goesOnWith([byLimit, {}]), goesOnWith([atLimit, {}])]).toEqual(['t1', 't1']);
  const question: Item = { id: 'limit', chatId: 'c', turnId: 't2', number: 9, createdAt: 1, kind: 'limit', limit: 1, used: 2, state: 'open', raisedTo: null };
  expect(goesOnWith([stopped, {}], {}, [question])).toBeNull();
  expect(goesOnWith([stopped, {}], {}, [{ ...question, state: 'answered' }])).toBe('t1');
});

test('nothing in a chat that Puffin runs by itself, or of a worker', () => {
  expect(goesOnWith([stopped], { byItself: { withLeftOut: false } })).toBeNull();
  expect(goesOnWith([stopped], { lead: { chatId: 'lead', itemId: 'team', name: 'Backend', isReviewer: false, taskId: null } })).toBeNull();
});

test('what was stored before loads as it was', () => {
  const before = { id: 't', chatId: 'c', number: 1, state: 'stopped', stoppedBy: 'user', problem: null, startedAt: 1, endedAt: 2, checkpointId: null };
  expect([Turn.parse(before).continues, Turn.parse(before).continueDismissed]).toEqual([undefined, undefined]);
  expect(ResultItem.parse(result('t')).asTested).toBeUndefined();
});
