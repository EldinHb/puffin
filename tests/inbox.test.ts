import { expect, test } from 'vitest';
import { chatStatus, inboxOf, limitOf, type Chat, type ChatState, type Item, type Plugin, type PluginWait, type Waiting } from '../src/protocol/index.ts';
import { laterTimes, timeBack } from '../src/ui/inbox/later.ts';
import { after, choiceOf, find, firstOf, inPlace, nextOfKind, step, type Found } from '../src/ui/inbox/places.ts';
import { aChat, aTurn } from './records.ts';

let number = 0;
/** Enough of an item for the list. It is asked at this time. */
const item = (kind: Item['kind'], chatId: string, at: number, more: object = {}) =>
  ({ id: `${chatId}-${kind}-${++number}`, chatId, turnId: `${chatId}-t`, number, createdAt: at, kind, state: 'open', title: 'Run a command', repositories: [], problem: null, workers: [], ...more }) as unknown as Item;
const chat = (id: string, items: Item[], { state = 'working', project = 'p', ...more }: { state?: 'working' | 'done' | 'failed' | 'stopped'; project?: string } & Partial<ChatState['chat']> = {}): ChatState => ({
  chat: aChat(id, project, more),
  loaded: true,
  turns: [aTurn(`${id}-t`, id, { state, startedAt: 1, endedAt: state === 'working' ? null : 7 })],
  items,
});
const wait = (id: string, more: Partial<PluginWait> = {}): PluginWait => ({ id, version: '1', since: 3, projectId: 'p', title: 'Cannot start', about: 'Packages', problem: { code: 'agent-not-signed-in', message: 'Nobody is signed in.', fix: null }, note: null, opens: { tabId: 'schedule', about: id }, ...more });
const plugin = (waits: PluginWait[], more: object = {}) => ({ id: 'schedules', isOn: true, waits, ...more }) as unknown as Plugin;
const state = (chats: ChatState[], plugins: Plugin[] = [], later: { id: string; version: string; until: number }[] = []) => ({ chats: new Map(chats.map((one) => [one.chat.id, one])), plugins, later });
const rows = (...args: Parameters<typeof state>) => inboxOf(state(...args), 100).now;
const kinds = (...args: Parameters<typeof state>) => rows(...args).map(({ kind }) => kind);

test('everything that waits is there: agents that stand still first, then finished work, the oldest first within a kind', () => {
  const chats = [
    chat('done', [item('result', 'done', 2)], { state: 'done' }),
    chat('says', [], { state: 'done', unread: 'says-t' }),
    chat('fails', [], { state: 'failed', unread: 'fails-t' }),
    { ...chat('cut', [], { state: 'stopped', unread: 'cut-t' }), turns: [aTurn('cut-t', 'cut', { state: 'stopped', stoppedBy: 'engine' })] },
    chat('stuck', [], { state: 'done', team: { itemId: 'x', state: 'stopped', problem: { code: 'internal', message: 'It got no further.', fix: null }, messages: 0 } }),
    chat('young', [item('question', 'young', 9)]),
    chat('old', [item('question', 'old', 4)]),
    ...(['approval', 'plan', 'team', 'repository'] as const).map((kind) => chat(kind, [item(kind, kind, 5)])),
    ...(['limit', 'watch', 'pull-request', 'review'] as const).map((kind) => chat(kind, [item(kind, kind, 5)], { state: 'done' })),
  ];
  expect(rows(chats, [plugin([wait('s')])]).map(({ kind, all }) => `${kind} ${all[0]!.chatId ?? all[0]!.id}`)).toEqual([
    'question old', 'question young', 'approval approval', 'plan plan', 'team team', 'repository repository', 'limit limit', 'watch watch', 'stuck stuck', 'failed fails', 'cut cut', 'plugin schedules:s', 'result done', 'answer says', 'pull-request pull-request', 'review review',
  ]);
  // No second status: a chat that says it needs the user is in here, and the other way round.
  for (const one of chats) if (chatStatus(one).state === 'needs-you') expect(kinds([one])).toHaveLength(1);
});

test('chats that were cut off at the same moment stand in the order of the chats, not in that of their ids', () => {
  const cut = (id: string) => ({ ...chat(id, [], { state: 'stopped', unread: `${id}-t` }), turns: [aTurn(`${id}-t`, id, { state: 'stopped', stoppedBy: 'engine', endedAt: 7 })] });
  expect(rows([cut('c'), cut('a'), cut('b')])[0]!.all.map(({ chatId }) => chatId)).toEqual(['c', 'a', 'b']);
});

test('an answer that was seen, a later turn, a dismissed one and a plugin that is off or came from others are not there', () => {
  expect(kinds([chat('a', [], { state: 'done' }), chat('b', [], { state: 'working', unread: 'before' }), chat('c', [], { state: 'stopped', unread: 'c-t' }), { ...chat('d', [], { state: 'failed', unread: 'd-t' }), turns: [aTurn('d-t', 'd', { state: 'failed', continueDismissed: true })] }])).toEqual([]);
  expect(kinds([], [plugin([wait('s')], { isOn: false }), plugin([wait('s')], { outside: {} })])).toEqual([]);
  expect(inboxOf(state([chat('a', [], { state: 'done', unread: 'a-t' })]), 100, ({ kind }) => kind === 'answer').now).toEqual([]);
});

test('what happens again while it was put away is there again: a team that got stuck, and a sign-in that is gone', () => {
  const stuck = (stoppedAt: number) => chat('a', [], { state: 'done', team: { itemId: 'x', state: 'stopped', problem: { code: 'internal', message: 'It got no further.', fix: null }, stoppedAt, messages: 0 } });
  const again = (before: ReturnType<typeof state>, now: ReturnType<typeof state>) => {
    const later = inboxOf(before, 10).now[0]!.all.map(({ id, version }) => ({ id, version, until: 50 }));
    return [before, now].map((one) => inboxOf({ ...one, later }, 10).now.length);
  };
  expect(again(state([stuck(3)]), state([stuck(4)]))).toEqual([0, 1]);
  expect(again(state([], [plugin([wait('s')])]), state([], [plugin([wait('s', { since: 4 })])]))).toEqual([0, 1]);
});

test('what is ready to push comes after finished work, and before reviews', () => {
  const done = { state: 'done' } as const;
  expect(kinds([chat('r', [item('review', 'r', 1)], done), chat('w', [item('watch', 'w', 2, { why: 'ready' })], done), chat('d', [item('watch', 'd', 3, { why: 'left' })], done), chat('a', [], { ...done, unread: 'a-t' })])).toEqual(['watch', 'answer', 'ready', 'review']);
});

test('a pull request that waits without a card has its own kind: first where an agent stopped, then your own, then reviews', () => {
  const pull = (group: NonNullable<PluginWait['group']>, at: number, projectId = 'p') => wait(`${group} ${at}`, { group, since: at, projectId, problem: null });
  const groups = ['changed-often', 'asks-review', 'check-failed', 'changes-asked', 'comments', 'before', 'to-merge', 'stopped'] as const;
  const chats = [chat('q', [item('question', 'q', 9)]), chat('w', [item('watch', 'w', 2, { why: 'ready' })], { state: 'done' }), chat('r', [item('review', 'r', 1)], { state: 'done' })];
  expect(kinds(chats, [plugin(groups.map((group, at) => pull(group, at)))])).toEqual(['question', 'stopped', 'ready', 'to-merge', 'before', 'comments', 'changes-asked', 'check-failed', 'review', 'asks-review', 'changed-often']);
  expect(rows([], [plugin([pull('to-merge', 1), pull('to-merge', 2), pull('to-merge', 3), pull('before', 1), pull('to-merge', 4, 'other')])]).map(({ kind, all }) => [kind, all.length])).toEqual([['to-merge', 3], ['to-merge', 1], ['before', 1]]);
});

test('after a review in a tab of its own the next review is there, also when other things came before it', () => {
  const review = (id: string, at: number) => chat(id, [item('review', id, at, { id })], { state: 'done' });
  const ask = chat('q', [item('question', 'q', 9)]);
  const [a, b, c] = [review('a', 1), review('b', 2), review('c', 3)] as const;
  const goes = (before: ChatState[], now: ChatState[], id: string) => nextOfKind(rows(before), rows(now), id)?.one?.id;
  expect(goes([ask, a, b], [ask, b], 'a')).toBe('b');
  expect(goes([ask, a, b], [ask, a], 'b')).toBe('a');
  expect(goes([a, b, c], [ask, a, c], 'b')).toBe('c'); // Out of a line of three.
  expect(goes([ask, a], [ask], 'a')).toBe(ask.items[0]!.id);
  expect(goes([a], [], 'a')).toBeUndefined();
});

test('three of a kind in one project are one line and count as one; two are not, and other projects stand apart', () => {
  const ask = (id: string, at: number, project = 'p') => chat(id, [item('approval', id, at)], { project });
  expect(rows([ask('a', 1), ask('b', 2)])).toHaveLength(2);
  const [line, other] = rows([ask('c', 3), ask('a', 1), ask('b', 2), ask('x', 4, 'q')]);
  expect(line).toMatchObject({ id: 'many:approval:p', since: 1, all: [{ chatId: 'a' }, { chatId: 'b' }, { chatId: 'c' }] });
  expect(other!.all).toHaveLength(1);
});

test('a line that was there stays one line and counts as one, until one thing is left', () => {
  const asks = ['a', 'b', 'c', 'd'].map((id, at) => chat(id, [item('approval', id, at)]));
  const lines = new Set(rows(asks).map(({ id }) => id));
  const left = (count: number) => inboxOf(state(asks.slice(-count)), 100, undefined, lines).now.map(({ id, all }) => [id, all.length]);
  expect([left(3), left(2)]).toEqual([[['many:approval:p', 3]], [['many:approval:p', 2]]]);
  expect(left(1)).toEqual([[rows(asks.slice(-1))[0]!.id, 1]]);
});

test('all chats of an agent at its limit are one line, of whatever project, and another one once the limit is over, until the user dealt with it', () => {
  const full = (id: string, until: number | undefined, more: object = {}) => {
    const one = chat(id, [], { state: 'failed', ...more });
    return { ...one, turns: [{ ...one.turns[0]!, problem: { code: 'agent-at-limit' as const, message: 'Full.', fix: null, ...(until !== undefined && { until }) } }] };
  };
  const chats = [full('a', 300), full('b', 200, { project: 'q' }), full('c', 300, { agentId: 'codex' })];
  const at = (now: number, all = chats) => inboxOf(state(all), now).now;
  expect(at(100).map(({ id, projectId, all }) => [id, projectId, all.map(({ chatId }) => chatId)])).toEqual([['limit:fake', null, ['a', 'b']], ['limit:codex', 'p', ['c']]]);
  // Each at its own time. Nothing goes on by itself, so they stay, also when the user saw them.
  const over = (now: number, all = chats) => at(now, all).map(({ id, all }) => [id, all.length, all[0]!.limit!.isOver]);
  expect(over(200)).toEqual([['limit:fake', 1, undefined], ['limit-over:fake', 1, true], ['limit:codex', 1, undefined]]);
  expect(over(300)).toEqual([['limit-over:fake', 2, true], ['limit-over:codex', 1, true]]);
  // Not when the user decided about the work of that turn, or chose already, nor what Puffin runs by itself.
  const thrown = full('e', 200);
  const dealt = [{ ...thrown, items: [item('result', 'e', 5, { state: 'thrown-away' })] }, full('f', 200, { goesOn: { turnId: 'f-t', at: 200 } }), full('g', 200, { byItself: { withLeftOut: false } })];
  expect([over(100, dealt), over(300, dealt)]).toEqual([[['limit:fake', 2, undefined]], []]);
  // Without an end it waits as any failure does, until it was seen.
  expect(at(100, [full('d', undefined, { unread: 'd-t' })]).map(({ kind }) => kind)).toEqual(['agent-limit']);
  expect(at(100, [full('d', undefined)])).toEqual([]);
  expect(chatStatus(chats[0]!)).toMatchObject({ state: 'failed', text: 'The agent is at its limit' });
  const chosen = (goesOn: Chat['goesOn']) => chatStatus({ ...chats[0]!, chat: { ...chats[0]!.chat, ...(goesOn && { goesOn }) } });
  const turnId = chats[0]!.turns.at(-1)!.id;
  expect(chosen({ turnId, at: 9 })).toMatchObject({ state: 'stopped', text: 'Goes on by itself' });
  expect(chosen({ turnId, at: 9, with: { agentId: 'codex', modelId: 'one', effortId: null } })).toMatchObject({ state: 'stopped', text: 'Waits for another agent' });
  expect(chosen({ turnId: 'an older one', at: 9 }).state).toBe('failed');
});

test('whether an agent is at its limit comes from what it says of the plan, and from where its chats ended', () => {
  const at = (windows: { name: string; usedPercent: number; resetsAt: number | null }[], chats: ChatState[] = []) => limitOf({ agents: [{ id: 'fake', subscription: { name: 'Max', windows, readAt: 0 } }], chats }, 'fake', 100);
  expect([at([]), at([{ name: 'Week', usedPercent: 99, resetsAt: 300 }]), at([{ name: 'Week', usedPercent: 100, resetsAt: 90 }]), at([{ name: 'Week, Opus', usedPercent: 100, resetsAt: 300 }])]).toEqual([null, null, null, null]);
  expect(at([{ name: 'Week', usedPercent: 100, resetsAt: 300 }, { name: '5 hours', usedPercent: 100, resetsAt: 200 }])).toEqual({ until: 300 });
  expect(at([{ name: 'Week', usedPercent: 100, resetsAt: null }])).toEqual({ until: null });
  const full = (until: number) => ({ ...chat('a', [], { state: 'failed' }), turns: [aTurn('t', 'a', { state: 'failed', problem: { code: 'agent-at-limit', message: '', fix: null, until } })] });
  expect([at([], [full(300)]), at([], [full(90)])]).toEqual([{ until: 300 }, null]);
});

test('what was put away counts from its time on, or as soon as the thing itself is another one', () => {
  const one = chat('a', [], { state: 'done', unread: 'a-t' });
  const { id, version } = rows([one])[0]!.all[0]!;
  const at = (now: number, asked = version) => inboxOf(state([one], [], [{ id, version: asked, until: 50 }]), now);
  expect([at(49).now.length, at(49).later.length]).toEqual([0, 1]);
  expect([at(50).now.length, at(50).later.length]).toEqual([1, 0]);
  expect([at(49, 'before').now.length, at(49, 'before').later.length]).toEqual([1, 0]);
});

test('streaming in one chat does not look through another again', () => {
  const [a, b] = [chat('a', [item('question', 'a', 1)]), chat('b', [item('question', 'b', 2)])];
  const before = rows([a, b])[0]!.all[0];
  expect(rows([a, { ...b }])[0]!.all[0]).toBe(before);
});

// ---- Where things stand ----

const list = (...ids: string[]) => rows(ids.map((id, index) => chat(id, [item(id.startsWith('q') ? 'question' : 'approval', id, index)], { project: id })));
const there = (all: ReturnType<typeof list>) => new Set(all.flatMap((row) => row.all.map(({ id }) => id)));
const names = (all: ReturnType<typeof list>) => all.map((row) => row.all.map(({ chatId }) => chatId).join('+'));
const found = (all: ReturnType<typeof list>, place: number, one?: Waiting): Found => find({ now: all, whenTime: [], later: [] }, there(all), one ? { ...choiceOf(all, place)!, one } : choiceOf(all, place)!);

const of = (now: ReturnType<typeof list>, whenTime: ReturnType<typeof list> = []) => ({ now, whenTime });

test('while the user is in the list nothing moves: what comes is added below, and what goes stays', () => {
  const before = list('b', 'c');
  const now = [...list('q'), before[1]!];
  expect(names(inPlace(before, now, () => false))).toEqual(['b', 'c', 'q']);
  expect(names(inPlace(before, now, ({ chatId }) => chatId === 'b'))).toEqual(['c', 'q']);
});

test('what is shown stays shown when it is settled elsewhere, and Next goes to what took its place', () => {
  const before = list('a', 'b', 'c');
  const now = [before[0]!, before[2]!];
  const gone = find({ now, whenTime: [], later: [] }, there(now), choiceOf(before, 1)!);
  expect(gone).toMatchObject({ isGone: true, one: { chatId: 'b' } });
  const lists = { now, whenTime: [] };
  expect(step(gone, 1, lists)?.one?.chatId).toBe('c');
  expect(step(gone, -1, lists)?.one?.chatId).toBe('a');
});

test('after an answer the next one is there: what took its place, the one before at the end, and nothing after the last', () => {
  const all = list('a', 'b', 'c');
  expect(after(found(all, 0), of(all.slice(1)))?.one?.chatId).toBe('b');
  expect(after(found(all, 2), of(all.slice(0, 2)))?.one?.chatId).toBe('b');
  expect(after(found(all, 0), of([]))).toBeNull();
});

test('questions that nobody waits for come after what waits, also with J and K and after an answer', () => {
  const [now, whenTime] = [list('a', 'b'), list('q')];
  const lists = { ...of(now, whenTime), later: [] };
  const time = find(lists, there([...now, ...whenTime]), choiceOf(whenTime, 0)!);
  expect(time).toMatchObject({ isTime: true, isLater: false, isGone: false });
  expect(step(found(now, 1), 1, lists)?.one?.chatId).toBe('q');
  expect([step(time, 1, lists), step(time, -1, lists)?.one?.chatId]).toEqual([null, 'b']);
  expect(after(time, of(now))?.one?.chatId).toBe('a');
  expect(after(found(now, 1), of([], whenTime))?.one?.chatId).toBe('q');
  expect(firstOf(of([], whenTime))?.one?.chatId).toBe('q');
});

test('a question that nobody waits for can be put away while its agent works on', () => {
  const asked = chat('a', [{ ...item('question', 'a', 1), meanwhile: 'I wait and see.' } as Item]);
  const one = inboxOf(state([asked]), 10).whenTime[0]!.all[0]!;
  const later = [{ id: one.id, version: one.version, until: 50 }];
  const at = (now: number) => inboxOf({ ...state([asked]), later }, now);
  expect([at(10).whenTime.length, at(10).later.length, at(60).whenTime.length, at(60).later.length]).toEqual([0, 1, 1, 0]);
});

test('a line opens on its list, then goes through its things and on to the next row', () => {
  const many = rows([...['a', 'b', 'c'].map((id, index) => chat(id, [item('approval', id, index)])), chat('z', [item('plan', 'z', 9)])]);
  const line = choiceOf(many, 0)!;
  expect(line.one).toBeNull();
  const [a, , c] = many[0]!.all;
  expect(step(found(many, 0, a), 1, of(many))?.one?.chatId).toBe('b');
  expect(step(found(many, 0, c), 1, of(many))?.one?.chatId).toBe('z');
  // Two are left, so it is no line any more. The next of them is shown all the same.
  const left = rows(['b', 'c'].map((id, index) => chat(id, [item('approval', id, index)])));
  const was = found(many, 0, a);
  expect(after({ ...was, row: { ...was.row, all: [a!, ...left.flatMap(({ all }) => all)] } }, of(left))?.one?.chatId).toBe('b');
});

test('Later is the next summary, tomorrow at nine or Monday at nine, on the clock of here, and one moment has one name', () => {
  const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();
  const all = (from: number, next: number, isOn = true) => laterTimes(from, { isOn, next }).map(({ text, until }) => [text, until]);
  // Friday 25 December 2026.
  expect(all(at(25, 8), at(25, 9))).toEqual([['With the next summary', at(25, 9)], ['Tomorrow', at(26, 9)], ['Next week', at(28, 9)]]);
  expect(all(at(25, 15), at(26, 9))).toEqual([['Tomorrow', at(26, 9)], ['Next week', at(28, 9)]]);
  expect(all(at(25, 15), at(26, 7))[0]).toEqual(['With the next summary', at(26, 7)]);
  expect(all(at(27, 15), at(28, 9))).toEqual([['Tomorrow', at(28, 9)]]); // On a Sunday.
  expect(all(at(28, 8), at(28, 9)).at(-1)).toEqual(['Next week', at(35, 9)]); // On a Monday it is the next one.
  // Without summaries it is only a time of today.
  expect(all(at(25, 8), at(25, 9), false)[0]).toEqual(['Later today', at(25, 9)]);
  expect(all(at(25, 15), at(26, 7), false)).toHaveLength(2);
  expect(laterTimes(at(25, 8), null)).toHaveLength(2);
  expect([at(25, 14), at(28, 9), at(35, 9)].map((time) => timeBack(time, at(25, 8)))).toEqual(['Today, 14:00', 'Monday, 09:00', 'Monday 4 January, 09:00']);
});
