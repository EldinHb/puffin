import { useEffect, type RefObject } from 'react';
import { asksOf, needsOf, type ChatState, type KeptInView, type NeedsYouItem } from '../../protocol/index.ts';
import { isTextList } from '../lib/check.ts';
import { savedStore } from '../lib/saved.ts';
import { createStore } from '../lib/store.ts';

// What stands above the reply box: what the chat asks, and what the user keeps in view, for as long as it is not on screen itself.

export type AskRow = { id: string; /** In the colour of what waits. */ isNeeded: boolean } & ({ item: NeedsYouItem; kept?: never } | { kept: KeptInView; item?: never });

const rows = new WeakMap<ChatState, AskRow[]>();

export function askRows(state: ChatState): AskRow[] {
  let found = rows.get(state);
  if (!found) {
    const needs = needsOf(state);
    found = [
      ...asksOf(state).map((item) => ({ id: item.id, isNeeded: needs.includes(item), item })),
      ...(state.chat.inView ?? []).map((kept) => ({ id: kept.itemId, isNeeded: false, kept })),
    ];
    rows.set(state, found);
  }
  return found;
}

/** Too long for above the reply box, or decided with more than its card: there is only the way to it. */
export const isElsewhere = ({ item }: AskRow) => item !== undefined && ['plan', 'team', 'repository', 'pull-request', 'review'].includes(item.kind);

/** The chats of which the user made the line a card. */
export const unfolded = savedStore<string[]>('asks-open', [], (saved) => (isTextList(saved) ? saved : null));
export const unfold = (chatId: string, isOpen: boolean) => unfolded.set((all) => [...all.filter((id) => id !== chatId), ...(isOpen ? [chatId] : [])]);

/** The chat above whose reply box the focus is. That line stays, also when all it has is on screen. */
export const inAsks = createStore<string | null>(null);

/** What the user wants to see in its chat, which can be further back than what is drawn. */
export const wanted = createStore<{ chatId: string; itemId: string } | null>(null);

// ---- What is on screen ----

/** What is not on screen, with where it is from there. */
export type Out = Record<string, 'up' | 'down'>;

/** By chat, what of it is not on screen. */
export const outOfView = createStore<Record<string, Out | undefined>>({});

/** Not only 0 and 1, because a message can be longer than the view. */
const STEPS = Array.from({ length: 21 }, (_, index) => index / 20);
const FIRST_LINE = 24;

/**
 * Follows whether the first line of these is on screen, and for what has buttons in `data-reach` whether their lower edge is:
 * those are what the user needs. `drawn` changes when there is more to find.
 */
export function useOnScreen(chatId: string, ids: string[], drawn: number, scroller: RefObject<HTMLElement | null>) {
  const key = ids.join('\n');
  useEffect(() => {
    const all = key ? key.split('\n') : [];
    const isOut = new Map<string, Out[string] | null>();
    const tell = () => {
      if (isOut.size < all.length) return;
      const out: Out = Object.fromEntries(all.flatMap((id) => (isOut.get(id) ? [[id, isOut.get(id)!]] : [])));
      const before = outOfView.get()[chatId];
      if (!before || JSON.stringify(before) !== JSON.stringify(out)) outOfView.set((now) => ({ ...now, [chatId]: out }));
    };
    const watched = new Map<Element, { id: string; isReach: boolean }>();
    const look = (element: Element, view: DOMRectReadOnly, { top, bottom, height }: DOMRectReadOnly) => {
      const { id, isReach } = watched.get(element)!;
      const isAbove = isReach ? bottom < view.top : top < view.top - 1;
      const isBelow = isReach ? bottom > view.bottom + 1 : top + Math.min(height, FIRST_LINE) > view.bottom + 1;
      isOut.set(id, isAbove ? 'up' : isBelow ? 'down' : null);
    };
    const list = scroller.current;
    // While the view had no room nothing was looked at, and the observer says nothing of what is out of view before and
    // after. So all of it is looked at when the room is back.
    const room = new ResizeObserver(() => {
      const view = list!.getBoundingClientRect();
      if (!view.height) return;
      for (const element of watched.keys()) look(element, view, element.getBoundingClientRect());
      tell();
    });
    if (list) room.observe(list);
    const watcher = new IntersectionObserver(
      (entries) => {
        for (const { target, rootBounds: view, boundingClientRect } of entries) {
          if (view?.height) look(target, view, boundingClientRect); // An open card has all the room.
        }
        tell();
      },
      { root: list, threshold: STEPS },
    );
    for (const id of all) {
      const buttons = scroller.current?.querySelector(`[data-reach="${CSS.escape(id)}"]`);
      const line = buttons ?? scroller.current?.querySelector(`[data-item="${CSS.escape(id)}"]`)?.firstElementChild;
      if (line) {
        watched.set(line, { id, isReach: Boolean(buttons) });
        watcher.observe(line);
      } else isOut.set(id, 'up'); // Further back than what is drawn.
    }
    tell();
    // From above the view to below it in one jump nothing comes into view, and the observer says nothing.
    const onScroll = () => {
      const view = scroller.current!.getBoundingClientRect();
      if (!view.height) return;
      for (const [element, { id }] of watched) if (isOut.get(id)) look(element, view, element.getBoundingClientRect());
      tell();
    };
    list?.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      watcher.disconnect();
      room.disconnect();
      list?.removeEventListener('scroll', onScroll);
    };
  }, [chatId, key, drawn, scroller]);
  useEffect(() => () => outOfView.set((now) => ({ ...now, [chatId]: undefined })), [chatId]);
}
