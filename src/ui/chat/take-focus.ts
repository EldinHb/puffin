import { useLayoutEffect, type KeyboardEvent, type RefObject } from 'react';
import { focusInside, panelElement } from '../lib/focus.ts';
import { wasSeen } from '../lib/motion.ts';
import { activeTab } from '../panes/workspace.ts';

// A card that asks a lot takes the focus when it comes, on the card itself: a second Enter starts nothing, and a screen reader says what it is.
// Never away from who is typing. And who begins to type after it goes on in the message box, with every letter.

/** Who pressed a key in the message box this short ago is still typing, also when nothing is in it yet. */
const TYPES_ON = 1500;
let lastKey = -Infinity;

export const typesNow = () => {
  lastKey = performance.now();
};

/** The focus is nowhere, or in the message box, where it stays after sending, and nothing is being written. */
function isFree(tabId: string) {
  const at = document.activeElement;
  if (at === document.body) return true;
  const box = panelElement(tabId)?.querySelector<HTMLTextAreaElement>('textarea[data-first]');
  return at === box && !box?.value && performance.now() - lastKey > TYPES_ON;
}

/** Has to stand before what marks the card as seen. Gives what the card does with a key. */
export function useFocusOnArrival(element: RefObject<HTMLElement | null>, id: string, isWanted: boolean) {
  useLayoutEffect(() => {
    const card = element.current!;
    if (!isWanted) return;
    const tabId = activeTab().id;
    const isHere = panelElement(tabId)?.contains(card) ?? false;
    // Only once the chat has moved up for it. For who reads further back it is out of sight.
    const watcher = new IntersectionObserver(([entry]) => {
      watcher.disconnect();
      if (entry?.isIntersecting && activeTab().id === tabId && isFree(tabId)) card.focus({ preventScroll: true });
    });
    if (isHere && !wasSeen(id)) watcher.observe(card);
    return () => {
      watcher.disconnect();
      if (card.contains(document.activeElement)) queueMicrotask(() => document.activeElement === document.body && focusInside(activeTab().id));
    };
  }, [element, id, isWanted]);
  return (event: KeyboardEvent) => {
    const isText = event.key.length === 1 && event.key !== ' ' && !event.metaKey && !event.ctrlKey;
    const isPaste = event.key === 'v' && event.metaKey;
    if (event.target === event.currentTarget && (isText || isPaste)) focusInside(activeTab().id); // The letter lands there.
  };
}
