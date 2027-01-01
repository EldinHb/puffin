import { expect, test } from 'vitest';
import { chatStatus, emptyState, nextState, Task, taskStatus, whyNotWorkerMode, workerMode, type Agent, type ApprovalItem, type Chat, type ResultItem, type Team, type Turn } from '../src/protocol/index.ts';
import { aChat, aTurn } from './records.ts';

// In which column a task is, and what it says there.

const team = (state: Team['state'] = 'working'): Team => ({ itemId: 'card', state, problem: null, messages: 0 });
const aTask = (id: string, more: Partial<Task> = {}): Task =>
  Task.parse({ id, chatId: 'lead', workerId: 'w', number: 1, title: id, text: '', after: [], isReview: false, createdAt: 1, startedAt: 1, question: null, handedInAt: null, summary: null, check: null, changes: [], takenInAt: null, findings: [], reviewedAt: null, droppedAt: null, ...more });
const review = (more: Partial<Task> = {}) => aTask('review', { workerId: 'r', number: 9, isReview: true, startedAt: null, ...more });
const worker = (id: string, taskId: string | null): Chat => aChat(id, 'p', { lead: { chatId: 'lead', itemId: 'card', name: id, isReviewer: id === 'r', taskId } });
const check = (state: 'waiting' | 'running' | 'passed' | 'returned', more = {}): Task['check'] => ({ state, clashes: [], tests: [], ...more });
const testing = [{ repositoryId: 'p', command: 'npm test', state: 'running' as const, output: '' }];
const asks: ApprovalItem = { id: 'ask', chatId: 'w', turnId: 'tw', number: 1, createdAt: 1, kind: 'approval', title: 'Run', detail: 'ls', note: null, reason: null, helper: null, address: null, repositoryId: null, always: null, forProject: false, state: 'open', allowed: null };
const finding = { text: 'x', round: 1, isSolved: false };

interface Scene { tasks: Task[]; state?: Team['state']; turn?: Turn['state']; reviewing?: Turn['state']; items?: (ApprovalItem | ResultItem)[] }
function chatWith({ tasks, state, turn, reviewing, items = [] }: Scene) {
  const now = nextState(emptyState, { type: 'welcome', seq: 0, snapshot: {
    projects: [], repositories: [], agents: [], plugins: [], prompts: [], specialists: [], withSpecialists: 'ask', safeguards: [], lowRoom: null, programs: [], later: [], summary: null, remote: emptyState.remote, tasks, items,
    chats: [aChat('lead', 'p', { team: team(state) })],
    workers: [worker('w', 'one'), worker('r', 'review')],
    turns: [aTurn('tl', 'lead'), ...(turn ? [aTurn('tw', 'w', { state: turn })] : []), ...(reviewing ? [aTurn('tr', 'r', { state: reviewing })] : [])],
  } });
  return now.chats.get('lead')!;
}
const result = (state: ResultItem['state']): ResultItem => ({ id: 'res', chatId: 'lead', turnId: 'tl', number: 2, createdAt: 2, kind: 'result', repositories: [], state, problem: null, canBringBack: false });

const taken = { handedInAt: 2, takenInAt: 3 };
test.each<[string, Scene]>([
  ['plan: Waits for its turn', { tasks: [aTask('one', { startedAt: null })] }],
  ['plan: Not started', { tasks: [aTask('one', { startedAt: null })], state: 'stopped' }],
  ['plan: Waits for “two”', { tasks: [aTask('one', { startedAt: null, after: ['two'] }), aTask('two', { number: 2 })] }],
  ['plan: Waits for “two” and “three”', { tasks: [aTask('one', { startedAt: null, after: ['two', 'three'] }), aTask('two', { number: 2 }), aTask('three', { number: 3 })] }],
  ['plan: Waits for its turn', { tasks: [aTask('one', { startedAt: null, after: ['two'] }), aTask('two', { number: 2, ...taken })] }],
  ['build: Working', { tasks: [aTask('one')], turn: 'working' }],
  ['build: Asks for approval', { tasks: [aTask('one')], turn: 'working', items: [asks] }],
  ['build: Solving a clash', { tasks: [aTask('one', { check: check('returned', { clashes: ['a'] }) })], turn: 'working' }],
  ['build: Tests failed, trying again', { tasks: [aTask('one', { check: check('returned') })], turn: 'working' }],
  ['build: Working on 1 finding', { tasks: [aTask('one', { findings: [finding] })], turn: 'working' }],
  ['build: Waits for your agent', { tasks: [aTask('one', { question: 'How?' })], turn: 'done' }],
  ['build: Failed', { tasks: [aTask('one')], turn: 'failed' }],
  ['build: Stopped', { tasks: [aTask('one')], turn: 'stopped' }],
  ['build: Stopped', { tasks: [aTask('one')], turn: 'done', state: 'stopped' }],
  ['check: Waits for its check', { tasks: [aTask('one', { handedInAt: 2, check: check('waiting') })], turn: 'done' }],
  ['check: Being checked', { tasks: [aTask('one', { handedInAt: 2, check: check('running') })], turn: 'done' }],
  ['check: Running the tests', { tasks: [aTask('one', { handedInAt: 2, check: check('running', { tests: testing }) })], turn: 'done' }],
  ['check: Done, will be reviewed at the end', { tasks: [aTask('one', taken), review()], turn: 'done' }],
  ['check: Being reviewed', { tasks: [aTask('one', taken), review({ startedAt: 4 })], turn: 'done', reviewing: 'working' }],
  ['finish: Waits for the others', { tasks: [aTask('one', taken), aTask('two', { number: 2 })], turn: 'done' }],
  ['finish: Waits for the others', { tasks: [aTask('one', { ...taken, reviewedAt: 4 }), review()], turn: 'done' }],
  ['finish: Ready to accept', { tasks: [aTask('one', taken)], state: 'done', items: [result('open')] }],
  ['finish: Accepted', { tasks: [aTask('one', taken)], state: 'done', items: [result('accepted')] }],
  ['finish: Thrown away', { tasks: [aTask('one', taken)], state: 'done', items: [result('thrown-away')] }],
  ['finish: 1 finding left open', { tasks: [aTask('one', { ...taken, findings: [finding] })], state: 'done' }],
  ['finish: Done', { tasks: [aTask('one', taken)], state: 'done' }],
])('%s', (says, scene) => {
  const chat = chatWith(scene);
  const of = (task: Task) => { const { column, text } = taskStatus(chat, task); return `${column}: ${text}`; };
  expect(of(scene.tasks[0]!)).toBe(says);
  // What agents say changes nothing.
  const words = 'Done! This is accepted, tested and reviewed.';
  expect(of({ ...scene.tasks[0]!, text: words, summary: words, title: words })).toBe(says);
});

test('a task whose agent is at its limit says so, also when the team stopped for that, and not when the user stopped it', () => {
  const waits = aTask('one', { waitsForAgent: { agentId: 'b', agentName: 'Bo', until: null, instead: null } });
  const says = (state: Team['state'], problem: Team['problem'] = null) => {
    const chat = chatWith({ tasks: [waits], turn: 'failed', state });
    return taskStatus({ ...chat, chat: { ...chat.chat, team: { ...chat.chat.team!, problem } } }, waits).text;
  };
  expect(says('working')).toBe('Waits, Bo is at its limit');
  expect(says('stopped', { code: 'agent-at-limit', message: 'Bo is at its limit.', fix: null })).toBe('Waits, Bo is at its limit');
  expect(says('stopped')).toBe('Failed');
});

test('a review is in Check until it is over', () => {
  const at = (more: Partial<Task>, reviewing?: Turn['state']) => {
    const chat = chatWith({ tasks: [aTask('one', taken), review(more)], ...(reviewing && { reviewing }) });
    const { column, text } = taskStatus(chat, chat.team!.tasks[1]!);
    return `${column}: ${text}`;
  };
  expect(at({ after: ['x'] })).toBe('plan: Waits for its turn');
  expect(at({ startedAt: 4 }, 'working')).toBe('check: Reviewing');
  expect(at({ startedAt: 4, takenInAt: 5 })).toBe('finish: Done');
});

test('the chat says what its team does', () => {
  const says = (scene: Partial<Scene>) => chatStatus(chatWith({ tasks: [aTask('one')], ...scene })).text;
  expect(says({ items: [result('open')] })).toBe('The team is working');
  expect(says({ items: [asks] })).toBe('Asks for approval');
  expect(says({ state: 'stopped' })).toBe('Stopped');
  expect(says({ state: 'done', items: [result('open')] })).toBe('Ready to accept');
});

test('a worker gets the wanted mode, or one that asks more, and never Auto for Full access', () => {
  const mode = (kind: 'ask' | 'edits' | 'auto' | 'full', more = {}) => ({ id: kind, name: kind, kind, description: '', ...more });
  const agent = (...modes: Agent['modes']) => ({ name: 'One', modes, models: [{ id: 'm', name: 'M', efforts: [], defaultEffortId: null, hasPrice: false, withoutModes: [{ modeId: 'edits', reason: 'No' }, { modeId: 'full', reason: 'Off.' }] }] });
  const all = agent(mode('ask'), mode('edits'), mode('auto', { workersWarning: 'Careful.' }), mode('full'));
  expect((['ask', 'edits', 'auto', 'full'] as const).map((wanted) => workerMode(all, 'other', wanted)?.id)).toEqual(['ask', 'edits', 'auto', 'full']); // A warning is no ban.
  expect(workerMode(all, 'm', 'full')?.id).toBe('ask'); // Not Auto, which this one has.
  expect(workerMode(agent(mode('ask'), mode('edits'), mode('auto')), 'other', 'full')?.id).toBe('edits');
  expect(workerMode(agent(mode('ask'), mode('edits'), mode('full')), 'other', 'auto')?.id).toBe('edits');
  expect(workerMode(agent(mode('ask'), mode('edits')), 'm', 'edits')?.id).toBe('ask');
  expect(workerMode(agent(mode('auto'), mode('full')), 'other', 'edits')).toBeNull();
  expect(whyNotWorkerMode(all, 'other', 'full')).toBeNull();
  expect(whyNotWorkerMode(all, 'm', 'full')).toBe('Off.');
  expect(whyNotWorkerMode(agent(mode('ask')), 'other', 'full')).toBe('One does not have Full access.');
});
