import { expect, test } from 'vitest';
import type { Chat, ChatState, Item, ResultItem, Task, Turn } from '../src/protocol/index.ts';
import { heldLine, lineOf, seenOf, workOf } from '../src/ui/chat/stands.ts';
import { aChat, aTurn } from './records.ts';

// What the line above the reply box says about the work of a chat, and when it says nothing.

const words = (turnId: string, text = 'Add an export\nof all plants'): Item => ({ id: `words-${turnId}`, chatId: 'c', turnId, number: 1, createdAt: 1, kind: 'text', from: 'user', text });
const file = { path: 'a.ts', change: 'modified' as const, added: 1, removed: 0, isBinary: false };
const result = (turnId: string, more: Partial<ResultItem> = {}): Item => ({
  id: `result-${turnId}`, chatId: 'c', turnId, number: 2, createdAt: 1, kind: 'result', state: 'open', problem: null, canBringBack: false,
  repositories: [{ repositoryId: 'p', files: [file, { ...file, path: 'b.ts' }], clashes: [], tests: null, accepted: null, message: '' } as unknown as ResultItem['repositories'][number]],
  ...more,
});

const stateOf = (turns: Partial<Turn>[], items: Item[], chat: Partial<Chat> = {}) =>
  ({ chat: aChat('c', 'p', chat), turns: turns.map((turn, index) => aTurn(`t${index + 1}`, 'c', { number: index + 1, ...turn })), items }) as ChatState;
const stopped = { state: 'stopped', stoppedBy: 'user' } as const;
const all = () => true;
const line = (state: ChatState, isOff: (place: string) => boolean = all, doing: string | null = null) => lineOf(workOf(state, false, false), isOff, doing);
const said = (state: ChatState, isOff?: (place: string) => boolean, doing?: string) => {
  const found = line(state, isOff, doing);
  return found && `${found.title} ${found.words}`.trim();
};

test('an open result, while its card is not on screen', () => {
  const chat = stateOf([{}], [words('t1'), result('t1')]);
  expect(said(chat)).toBe('Ready to accept: 2 changed files');
  expect(line(chat)).toMatchObject({ icon: 'ready', place: 'result-t1', goOn: null });
  expect(said(chat, () => false)).toBeNull();
  expect(said(chat, all, 'Accepting')).toBe('Accepting: 2 changed files');
  expect(said(stateOf([{}], [result('t1', { state: 'accepted' })]))).toBeNull();
  expect(said(stateOf([{}, { state: 'working' }], [result('t1')]))).toBe('Not accepted yet: 2 changed files');
});

test('stopped work, with the words that began it, and with the result that is open', () => {
  const chat = stateOf([stopped], [words('t1')]);
  expect(said(chat)).toBe('Stopped: Add an export');
  expect(line(chat)).toMatchObject({ place: 't1-end', goOn: { label: 'Continue with “Add an export”', turnId: 't1' } });
  expect(said(stateOf([stopped], []))).toBe('Stopped');

  const both = stateOf([{}, stopped], [words('t1'), result('t1'), words('t2', 'More')]);
  expect(said(both)).toBe('Stopped. Ready to accept: 2 changed files');
  expect(line(both)!.place).toBe('result-t1');
  expect(said(both, (place) => place === 't2-end')).toBe('Stopped: More');
  expect(said(both, (place) => place === 'result-t1')).toBe('Ready to accept: 2 changed files');
});

test('with the focus in it, the line goes on leading where it led', () => {
  const work = workOf(stateOf([{}, stopped], [words('t1'), result('t1'), words('t2', 'More')]), false, false);
  // The result is on screen and the stop is below: the line leads to the stop, also after both count as not seen.
  const seen = seenOf(work, (place) => place === 't2-end');
  expect(seen).toEqual(['result-t1']);
  expect(heldLine(work, seen, null)).toMatchObject({ place: 't2-end', title: 'Stopped:' });
  // All of it was on screen then: the line stays.
  expect(heldLine(work, seenOf(work, () => false), null)).toMatchObject({ place: 'result-t1' });
});

test('a stopped team has one Continue, and cannot be left stopped', () => {
  const team = { itemId: 'team', state: 'stopped', messages: 3, problem: null } as unknown as Chat['team'];
  const atEnd = line(stateOf([{}], [], { team }))!;
  expect(atEnd).toMatchObject({ title: 'The team stopped:', words: '0 of 0 tasks done', place: 'team-stopped-3', goOn: { label: 'Continue with the team', turnId: null } });
  expect(workOf(stateOf([stopped], [words('t1')], { team }), false, false).stop).toMatchObject({ place: 't1-end', turnId: 't1' });
  // Talk after the stopped turn of the lead: the one of the team stays the only one.
  expect(workOf(stateOf([stopped, {}], [words('t1'), words('t2')], { team }), false, false).stop).toMatchObject({ place: 'team-stopped-3', turnId: null });
  // The turn of the lead was left stopped: the team still goes on with its own Continue.
  expect(workOf(stateOf([{ ...stopped, continueDismissed: true }], [words('t1')], { team }), false, false).stop).toMatchObject({ place: 'team-stopped-3', turnId: null });
});

test('in Plugin Studio the preview has the way on, until something is wrong', () => {
  const chat = stateOf([{}], [result('t1')]);
  expect(workOf(chat, true, false).result).toBeNull();
  expect(workOf(chat, true, true).result).not.toBeNull();
});

const task = (number: number, more: Partial<Task> = {}): Task => ({
  id: `task${number}`, chatId: 'c', workerId: `w${number}`, number, title: `Part ${number}`, text: '', files: [], after: [], isReview: false, createdAt: 1,
  startedAt: 2, question: null, handedInAt: null, takenInAt: null, summary: null, check: null, findings: [], reviewedAt: null, ...more,
} as Task);

/** A team at work: each task has its own worker, with a turn in that state. */
function teamAt(tasks: [Task, Turn['state']?][], lead: Turn['state'] = 'done') {
  const team = { itemId: 'team', state: 'working', messages: 0, problem: null } as unknown as Chat['team'];
  const workers = tasks.map(([one, state = 'working']) => ({
    ...stateOf([state === 'stopped' ? stopped : { state }], []),
    chat: aChat(one.workerId, 'p', { title: `Agent ${one.number}`, lead: { chatId: 'c', itemId: 'team', name: `Agent ${one.number}`, isReviewer: false, taskId: one.id } }),
  }));
  return { ...stateOf([{ state: lead }], [], { team }), team: { tasks: tasks.map(([one]) => one), workers, messages: [] } } as unknown as ChatState;
}

test('a team at work: who is at something, in the words that fit how many', () => {
  const waiting = task(9, { startedAt: null });
  expect(said(teamAt([[task(1)], [waiting]]))).toBe('0 of 2 tasks done. Agent 1: Part 1');
  expect(said(teamAt([[task(1)], [task(2)], [task(3)]]))).toBe('0 of 3 tasks done. Agent 1, Agent 2 and Agent 3 are at work');
  expect(said(teamAt([[task(1)], [task(2)], [task(3)], [task(4)]]))).toBe('0 of 4 tasks done. 4 agents are at work');
  expect(said(teamAt([[task(1, { handedInAt: 3, takenInAt: 4 }), 'done']], 'working'))).toBe('1 of 1 task done. Your agent is at work');
  const idle = line(teamAt([[task(1), 'stopped'], [waiting]]))!;
  expect([idle.icon, idle.words, idle.team!.rows.map(({ title }) => title), idle.team!.done, idle.team!.toCome]).toEqual(['groups', '', ['Part 1'], 0, 1]);
  expect(said(teamAt([[task(1)]]), () => false)).toBeNull();
});
