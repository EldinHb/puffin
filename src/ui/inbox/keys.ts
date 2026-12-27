import { isEditingText } from '../lib/focus.ts';
import { flash } from '../lib/motion.ts';
import { isEarlyKey } from './early.ts';
import { card, focusList, go, placeNow } from './inbox.ts';

// Letters that work in the Inbox alone. What cannot be taken back, or is a yes for more than this once, has no letter.

const STEPS: Record<string, 1 | -1> = { j: 1, k: -1 };
const ARROWS: Record<string, 1 | -1> = { ArrowDown: 1, ArrowUp: -1 };

/** Does what the key is for here. False when it is for nobody in the Inbox. */
export function onInboxKey(event: KeyboardEvent): boolean {
  if (event.metaKey || event.ctrlKey || event.altKey) return false;
  const place = placeNow();
  if (!place) return false;
  const { key } = event;
  if (key === 'Escape') {
    if (place === 'list') return false;
    if (isEditingText()) card()?.querySelector<HTMLElement>('[data-first]')?.focus({ preventScroll: true });
    else focusList();
    return true;
  }
  if (isEditingText()) return false;
  const row = place === 'list' ? document.activeElement?.closest('.inrow') : null;
  if (row && ARROWS[key]) {
    go(ARROWS[key]);
    return true;
  }
  const letter = key.toLowerCase();
  const button = /^[a-z1-9]$/.test(letter) ? card()?.querySelector<HTMLElement>(`[data-letter="${letter.toUpperCase()}"]`) : null;
  if (!STEPS[letter] && !button) return false;
  // What is shown is not what has the focus, so nobody can say which of the two is meant.
  const isOtherRow = place === 'list' && !row?.hasAttribute('aria-current');
  if (event.repeat) return true;
  if (STEPS[letter]) go(STEPS[letter]);
  else if (!isOtherRow && !isEarlyKey(button!, event)) press(button!, letter);
  return true;
}

function press(button: HTMLElement, letter: string) {
  if (button instanceof HTMLInputElement) return button.focus();
  // A yes by a letter is quickly given, so first all of it has to be in view.
  const more = letter === 'a' && button.closest('section')?.querySelector('.read-all:has(> .more)');
  if (more) {
    flash(more);
    more.querySelector<HTMLElement>('[tabindex]')?.focus();
  } else button.click();
}
