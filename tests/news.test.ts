import { expect, test } from 'vitest';
import type { ApprovalItem, ChatState, Turn } from '../src/protocol/index.ts';
import { newsOfChats, Teller, type News } from '../src/ui/shell/news.ts';
import { aChat, aTurn } from './records.ts';

type Kind = 'working' | 'asks' | 'done' | 'failed' | 'stopped';

/** A chat in this state, in its turn with this number. */
function chat(id: string, title: string, kind: Kind, number = 1): ChatState {
  const state: Turn['state'] = kind === 'asks' ? 'working' : kind;
  const ask = {
    id: `${id}-ask-${number}`, chatId: id, turnId: `${id}-${number}`, number, createdAt: number, kind: 'approval', state: 'open', allowed: null,
    title: 'Run a command', detail: 'curl -H "token: secret"',
  } as ApprovalItem;
  return { chat: { ...aChat(id, 'p'), title }, loaded: true, turns: [aTurn(`${id}-${number}`, id, { number, state, endedAt: state === 'working' ? null : number })], items: kind === 'asks' ? [ask] : [] };
}
const all = (...chats: ChatState[]) => newsOfChats(new Map(chats.map((one) => [one.chat.id, one])));
const nobody = () => false;
const looksAt = (id: string) => (opens: News['opens']) => 'chatId' in opens && opens.chatId === id;

test('it says the name of the chat and what is needed, and never the command', () => {
  const teller = new Teller(all(chat('a', 'Frost', 'working')));
  const now = all(chat('a', 'Frost', 'asks'));
  expect(teller.hasNews(now, nobody)).toBe(true);
  expect(teller.tell(now, nobody)).toEqual({ title: 'Frost', text: 'Asks for approval', opens: { chatId: 'a' } });
  // Once.
  expect(teller.hasNews(now, nobody)).toBe(false);
  expect(teller.tell(now, nobody)).toBeNull();
});

test('done and failed are told; working, stopped by the user, and what was there at the start are not', () => {
  const teller = new Teller(all(chat('a', 'A', 'done'), chat('b', 'B', 'working'), chat('c', 'C', 'working')));
  expect(teller.hasNews(all(chat('a', 'A', 'done'), chat('b', 'B', 'working'), chat('c', 'C', 'stopped')), nobody)).toBe(false);
  expect(teller.tell(all(chat('b', 'B', 'done')), nobody)).toMatchObject({ text: 'Done' });
  expect(teller.tell(all(chat('b', 'B', 'done'), chat('c', 'C', 'failed', 2)), nobody)).toMatchObject({ title: 'News in 2 chats', text: 'B: Done\nC: Failed' });
});

test('what the user looks at is not told, also not later', () => {
  const teller = new Teller(all(chat('a', 'A', 'working'), chat('b', 'B', 'working')));
  const now = all(chat('a', 'A', 'asks'), chat('b', 'B', 'asks'));
  expect(teller.tell(now, looksAt('a'))).toMatchObject({ title: 'B' });
  expect(teller.hasNews(now, nobody)).toBe(false);
});

test('several become one, which opens one that needs the user', () => {
  const ids = ['a', 'b', 'c', 'd'];
  const teller = new Teller(all(...ids.map((id) => chat(id, id.toUpperCase(), 'working'))));
  const [a, ...rest] = ids.map((id, index) => chat(id, id.toUpperCase(), 'asks', index + 1));
  expect(teller.tell(all(a!, ...rest), nobody)).toEqual({ title: '4 chats need you', text: 'A: Asks for approval\nB: Asks for approval\nC: Asks for approval\nand 1 more', opens: { chatId: 'a' } });

  // One that comes later joins what is still there.
  const later = new Teller(all(chat('a', 'A', 'working'), chat('b', 'B', 'working')));
  later.tell(all(chat('a', 'A', 'done'), chat('b', 'B', 'working')), nobody);
  expect(later.tell(all(chat('a', 'A', 'done'), chat('b', 'B', 'asks', 2)), nobody)).toMatchObject({ title: 'News in 2 chats', opens: { chatId: 'b' } });
});

test('it is over when its chat is opened, answered or removed, and not before', () => {
  const asks = all(chat('a', 'A', 'asks'), chat('b', 'B', 'working'));
  const told = () => {
    const teller = new Teller(all(chat('a', 'A', 'working'), chat('b', 'B', 'working')));
    teller.tell(asks, nobody);
    return teller;
  };
  expect(told().isOver(asks, nobody)).toBe(false);
  expect(told().isOver(asks, looksAt('b'))).toBe(false);
  expect(told().isOver(asks, looksAt('a'))).toBe(true);
  expect(told().isOver(all(chat('a', 'A', 'working')), nobody)).toBe(true);
  expect(told().isOver(all(chat('b', 'B', 'working')), nobody)).toBe(true);
  const teller = told();
  teller.isOver(asks, looksAt('a'));
  expect(teller.isOver(asks, looksAt('a'))).toBe(false); // It is taken away once.
});

test('a long name is cut off', () => {
  const teller = new Teller(all(chat('a', 'A', 'working')));
  expect(teller.tell(all(chat('a', 'word '.repeat(60), 'done')), nobody)!.title.length).toBeLessThanOrEqual(80);
});

test('news of an added plugin is told once, with chats too, and again when it happens anew', () => {
  const stuck = (key: string): News => ({ id: 'weather.day s', key, at: 5, title: 'Packages', text: 'Frost tonight', needsYou: true, opens: { pluginId: 'weather', tabId: 'day', about: 's' } });
  const teller = new Teller([]);
  expect(teller.tell([stuck('1')], nobody)).toEqual({ title: 'Packages', text: 'Frost tonight', opens: { pluginId: 'weather', tabId: 'day', about: 's' } });
  expect(teller.hasNews([stuck('1')], nobody)).toBe(false);
  expect(teller.isOver([], nobody)).toBe(true);
  expect(teller.hasNews([stuck('2')], nobody)).toBe(true);
  expect(teller.tell([stuck('2'), ...all(chat('a', 'A', 'asks'))], nobody)).toMatchObject({ title: '2 things need you', opens: { chatId: 'a' } });
});

test('a chat that nobody wrote in tells nothing, and neither does the question of a worker', () => {
  const asks = chat('a', 'A', 'asks');
  expect(all({ ...asks, chat: { ...asks.chat, byItself: { withLeftOut: false } } })).toEqual([]);
  const lead = chat('a', 'A', 'working');
  const worker = { ...asks, chat: { ...asks.chat, id: 'w' }, turns: asks.turns.map((turn) => ({ ...turn, chatId: 'w' })), items: asks.items.map((item) => ({ ...item, chatId: 'w' })) };
  expect(all({ ...lead, team: { tasks: [], workers: [worker] } } as unknown as ChatState)).toEqual([]);
});
