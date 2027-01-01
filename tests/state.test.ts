import { expect, test } from 'vitest';
import {
  addUsage,
  chatStatus,
  emptyState,
  nextState,
  readLines,
  type ApprovalItem,
  type Change,
  type Chat,
  type ClientState,
  type PluginAsk,
  type ResultItem,
  type Snapshot,
  type TextItem,
  type Turn,
} from '../src/protocol/index.ts';
import { aChat, aTurn, needsYou } from './records.ts';

const chat = (id: string): Chat => aChat(id, 'p');
const turn = (state: Turn['state'], number = 1): Turn => aTurn(`turn-${number}`, 'a', { number, state, endedAt: null });
const text = (id: string, number: number, words = ''): TextItem => ({
  id, chatId: 'a', turnId: 'turn-1', number, createdAt: number, kind: 'text', from: 'agent', text: words,
});
const approval = (state: ApprovalItem['state'], number = 5): ApprovalItem => ({
  id: 'ask', chatId: 'a', turnId: 'turn-1', number, createdAt: number,
  kind: 'approval', title: 'Run', detail: 'ls', note: null, reason: null, helper: null, address: null, repositoryId: null, always: null, forProject: false, state, allowed: null,
});
const snapshot = (extra: Partial<Snapshot> = {}): Snapshot => ({
  projects: [], repositories: [], agents: [], chats: [chat('a'), chat('b')], turns: [], items: [], workers: [], tasks: [], plugins: [], prompts: [], specialists: [], withSpecialists: 'ask', safeguards: [], lowRoom: null, programs: [], later: [], summary: null, remote: emptyState.remote, ...extra,
});
const start = (extra?: Partial<Snapshot>) => nextState(emptyState, { type: 'welcome', seq: 0, snapshot: snapshot(extra) });
const change = (state: ClientState, ...changes: Change[]) =>
  changes.reduce((now, one, index) => nextState(now, { type: 'change', seq: index + 1, change: one }), state);

test('a chat has a status when its team is there and its workers are not yet', () => {
  const working = change(start({ turns: [turn('done')] }), { type: 'chat', chat: { ...chat('a'), team: { itemId: 'plan', state: 'working', problem: null, messages: 0 } } });
  expect(working.chats.get('a')!.team).toBeUndefined();
  expect(chatStatus(working.chats.get('a')!)).toMatchObject({ state: 'working' });
});

test('streamed text is added to its item and leaves the rest as it was', () => {
  const before = change(start(), { type: 'item', item: text('one', 1, 'Hello') }, { type: 'item', item: text('two', 2) });
  const after = change(before, { type: 'text', chatId: 'a', itemId: 'two', text: 'wor' }, { type: 'text', chatId: 'a', itemId: 'two', text: 'ld' });
  expect(after.chats.get('a')!.items[1]).toMatchObject({ text: 'world' });
  expect(after.chats.get('a')!.items[0]).toBe(before.chats.get('a')!.items[0]);
  expect(after.chats.get('b')).toBe(before.chats.get('b'));
  expect(after.projects).toBe(before.projects);
});

test('what an agent left running is with its chat until nothing runs any more, also when the chat changes', () => {
  const program = { id: 'web', chatId: 'a', command: 'npm run dev', startedAt: 1, ports: [] };
  const before = start({ programs: [program] });
  expect([before.chats.get('a')!.programs, before.chats.get('b')!.programs]).toEqual([[program], undefined]);
  const listens = change(before, { type: 'programs', chatId: 'a', programs: [{ ...program, ports: [5173] }] }, { type: 'turn', turn: turn('working') });
  expect(listens.chats.get('a')!.programs).toEqual([{ ...program, ports: [5173] }]);
  expect(listens.chats.get('b')).toBe(before.chats.get('b'));
  expect(change(listens, { type: 'programs', chatId: 'a', programs: [] }).chats.get('a')).not.toHaveProperty('programs');
});

test('a chat that is not loaded shows its status, and loading it brings the rest in order', () => {
  const partial = start({ turns: [turn('working')], items: [approval('open')] });
  expect(partial.chats.get('a')!.loaded).toBe(false);
  expect(chatStatus(partial.chats.get('a')!)).toMatchObject({ state: 'needs-you', icon: 'approval' });
  expect(needsYou(partial)).toHaveLength(1);
  // Text whose beginning we do not have is left out.
  expect(change(partial, { type: 'text', chatId: 'a', itemId: 'one', text: 'x' })).toBe(partial);

  const loaded = nextState(partial, { type: 'chat', chatId: 'a', turns: [turn('working')], items: [text('one', 1), approval('open')] });
  expect(loaded.chats.get('a')!.loaded).toBe(true);
  expect(loaded.chats.get('a')!.items.map((item) => item.id)).toEqual(['one', 'ask']);
});

test('items keep their order and a new version takes the place of the old one', () => {
  const state = change(
    start(),
    { type: 'item', item: approval('open', 2) },
    { type: 'item', item: text('one', 1) },
    { type: 'item', item: text('three', 3) },
    { type: 'item', item: approval('answered', 2) },
  );
  const { items } = state.chats.get('a')!;
  expect(items.map((item) => item.id)).toEqual(['one', 'ask', 'three']);
  expect(items[1]).toMatchObject({ state: 'answered' });
  expect(needsYou(state)).toEqual([]);
});

test('the status follows the last turn', () => {
  const statusAfter = (...changes: Change[]) => chatStatus(change(start(), ...changes).chats.get('a')!).text;
  expect(statusAfter()).toBe('New');
  expect(statusAfter({ type: 'turn', turn: turn('failed') })).toBe('Failed');
  expect(statusAfter({ type: 'turn', turn: turn('failed') }, { type: 'turn', turn: turn('working', 2) })).toBe('Working');
});

test('a turn that Puffin looked at later does not hide its result, and one that really failed stays failed', () => {
  const result = (state: ResultItem['state'], problem: ResultItem['problem'] = null): ResultItem => ({ id: 'result', chatId: 'a', turnId: 'turn-1', number: 1, createdAt: 1, kind: 'result', repositories: [], state, problem, canBringBack: false });
  const after = (last: Turn, item: ResultItem) => {
    const state = change(start(), { type: 'turn', turn: turn('done') }, { type: 'item', item }, { type: 'turn', turn: last });
    return [chatStatus(state.chats.get('a')!).text, needsYou(state).length];
  };
  const seen = { ...turn('failed', 2), isUnseen: false };
  const problem = { code: 'outdated' as const, message: 'There is newer work.', fix: null };
  expect(after(seen, result('open'))).toEqual(['Ready to accept', 1]);
  expect(after(seen, result('open', problem))).toEqual(['Cannot be accepted yet', 1]);
  expect(after(seen, result('accepted'))).toEqual(['Accepted', 0]);
  expect(after(seen, result('thrown-away'))).toEqual(['Thrown away', 0]);
  expect(after({ ...seen, isUnseen: true }, result('open', problem))).toEqual(['Failed', 0]);
  expect(after(turn('failed', 2), result('open'))).toEqual(['Failed', 0]);
  expect(after(turn('stopped', 2), result('open'))).toEqual(['Stopped', 0]);
});

test('a lost connection keeps what is on screen, and reconnecting goes on from there', () => {
  const online = change(start(), { type: 'item', item: text('one', 1, 'Hello') });
  const offline = nextState(online, { type: 'offline', problem: null });
  expect(offline).toMatchObject({ connection: 'offline' });
  const back = nextState(offline, { type: 'welcome', seq: 9, snapshot: null });
  expect(back).toMatchObject({ connection: 'online', problem: null });
  expect(back.chats).toBe(online.chats);
});

test('questions of plugins to an agent are only there while the engine is', () => {
  const question: PluginAsk = { id: 'q', pluginId: 'guest', panelId: 'p', pluginName: 'Guest', text: 'Moss?', agentId: 'fake', agentName: 'Fake', modelId: 'm', modelName: 'M', state: 'asks', since: 1 };
  const asked = nextState(start(), { type: 'plugin-asks', asks: [question] });
  expect(asked.pluginAsks).toEqual([question]);
  expect(nextState(asked, { type: 'offline', problem: null }).pluginAsks).toEqual([]);
  expect(nextState(asked, { type: 'welcome', seq: 0, snapshot: snapshot() }).pluginAsks).toEqual([]);
});

test('lines are put together from any pieces', () => {
  const lines: string[] = [];
  const read = readLines((line) => lines.push(line), 1000, () => {});
  for (const piece of ['{"a"', ':1}\n{"b":2}\n', '\n{"c"', ':3}', '\n{"d"']) read(piece);
  expect(lines).toEqual(['{"a":1}', '{"b":2}', '{"c":3}']);
});

test('nothing used beside something unknown is no amount of money', () => {
  const used = (dollars: number | null) => ({ inputTokens: 1, cachedTokens: 0, outputTokens: 1, dollars });
  expect([[null, 0], [0, null], [null, null], [null, 2], [0, 0], [1, 2]].map(([one, other]) => addUsage(used(one!), used(other!)).dollars)).toEqual([null, null, null, 2, 0, 3]);
});
