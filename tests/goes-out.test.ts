import { describe, expect, test } from 'vitest';
import { WatchItem, type ChatState, type Item } from '../src/protocol/index.ts';
import { goesOut } from '../src/ui/plugins/git/goes-out.ts';

const WHY = WatchItem.shape.why.options;
const card = (why: WatchItem['why'], more: Partial<WatchItem> = {}) => ({ id: 'card', chatId: 'home', turnId: 't2', number: 5, kind: 'watch', why, note: null, state: 'open', ...more }) as WatchItem;
const round = (id: string, number: number, more: object = {}) => ({ id, chatId: 'home', turnId: 't2', number, kind: 'round', files: [], answers: [], ...more }) as unknown as Item;
const result = (chatId: string, turnId: string) => ({ id: `r-${turnId}`, chatId, turnId, number: 1, kind: 'result' }) as unknown as Item;
const chats = (loaded: boolean, items: Item[], work: Item[] = []) => (id: string) => ({ home: { loaded, items }, work: { loaded: false, items: work } })[id] as unknown as ChatState | undefined;

describe('what a card sends after a yes', () => {
  test('is in view or the card does not send, for each kind of card', () => {
    for (const why of WHY) {
      const found = goesOut(card(why, { roundId: 'round' }), chats(false, []));
      const sends = ['ready', 'sensitive', 'unknown-send'].includes(why);
      expect([why, found.is]).toEqual([why, !sends ? 'nothing' : why === 'unknown-send' ? 'gone' : 'loading']);
    }
    expect(goesOut(card('unknown-send', { note: 'Done.' }), chats(false, []))).toEqual({ is: 'note', text: 'Done.' });
  });

  test('is the round that the card names, or else the one before it', () => {
    const items = [round('old', 1), round('mine', 4), round('later', 7)];
    expect(goesOut(card('ready', { roundId: 'old' }), chats(true, items))).toMatchObject({ is: 'round', round: { id: 'old' } });
    expect(goesOut(card('sensitive'), chats(true, items))).toMatchObject({ is: 'round', round: { id: 'mine' } });
  });

  test('is never another round because the right one is not here yet', () => {
    expect(goesOut(card('sensitive'), chats(false, [round('old', 1)]))).toEqual({ is: 'loading' });
    expect(goesOut(card('ready', { roundId: 'mine' }), chats(false, [round('old', 1)]))).toEqual({ is: 'loading' });
    expect(goesOut(card('ready', { roundId: 'mine' }), chats(true, [round('old', 1)]))).toEqual({ is: 'gone' });
    expect(goesOut(card('ready', { roundId: 'mine' }), () => undefined)).toEqual({ is: 'gone' });
  });

  test('has its change with it, also when the work was closed off in a chat of its own', () => {
    const here = chats(true, [result('home', 't1'), round('mine', 4), result('home', 't2')]);
    expect(goesOut(card('ready', { roundId: 'mine' }), here)).toMatchObject({ result: { id: 'r-t2' } });
    const apart = chats(true, [round('mine', 4, { workId: 'work' })], [result('work', 'w1'), result('work', 'w2')]);
    expect(goesOut(card('ready', { roundId: 'mine' }), apart)).toMatchObject({ result: { id: 'r-w2' } });
  });
});
