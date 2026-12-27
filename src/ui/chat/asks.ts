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

/** By chat, what of it is not on screen. */
export const outOfView = createStore<Record<string, string[] | undefined>>({});

/** Not only 0 and 1, because a message can be longer than the view. */
const STEPS = Array.from({ length: 21 }, (_, index) => index / 20);
const FIRST_LINE = 24;

/** Follows whether the first line of these is on screen. `drawn` changes when there is more to find. */
export function useOnScreen(chatId: string, ids: string[], drawn: number, scroller: RefObject<HTMLElement | null>) {
  const key = ids.join('\n');
  useEffect(() => {
    if (!key) return;
    const all = key.split('\n');
    const isOut = new Map<string, boolean>();
    const tell = () => {
      if (isOut.size < all.length) return;
      const out = all.filter((id) => isOut.get(id));
      const before = outOfView.get()[chatId];
      if (!before || before.join('\n') !== out.join('\n')) outOfView.set((now) => ({ ...now, [chatId]: out }));
    };
    const idOf = new Map<Element, string>();
    const watcher = new IntersectionObserver(
      (entries) => {
        for (const { target, rootBounds: view, boundingClientRect: { top, height } } of entries) {
          if (!view?.height) continue; // An open card has all the room.
          isOut.set(idOf.get(target)!, top < view.top - 1 || top + Math.min(height, FIRST_LINE) > view.bottom + 1);
        }
        tell();
      },
      { root: scroller.current, threshold: STEPS },
    );
    for (const id of all) {
      const line = scroller.current?.querySelector(`[data-item="${CSS.escape(id)}"]`)?.firstElementChild;
      if (line) {
        idOf.set(line, id);
        watcher.observe(line);
      } else isOut.set(id, true);
    }
    tell();
    return () => watcher.disconnect();
  }, [chatId, key, drawn, scroller]);
  useEffect(() => () => outOfView.set((now) => ({ ...now, [chatId]: undefined })), [chatId]);
}
