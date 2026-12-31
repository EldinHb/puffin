import { standsSince } from '../lib/arrivals.ts';
import { isEntering } from '../lib/motion.ts';
import { card, shownSince } from './inbox.ts';

// A second click, or a key, that was meant for what stood there before does nothing to what stands there now.
// This holds for everything in the Inbox, for each card in a chat that asks something, and for the window with rights. Not for `data-steps`:
// that only goes from one thing to another or folds, and stands where no answer does.

const LONG_ENOUGH = 400;
const ASKS = '.approval, .card.ask, .teamplan, .menu[data-answers], .fullask[data-answers], .row[data-answers], .standline[data-answers]';

/** `at` is when the user pressed, and `from` when that began: the first of two or more quick clicks. */
function isEarly(target: Element, at: number, from = at): boolean {
  const asks = target.closest(ASKS);
  const isInInbox = card()?.contains(target) ?? false;
  if (!asks && !isInInbox) return false;
  const since = Math.max(standsSince(asks), isInInbox ? shownSince() : 0);
  return at - since < LONG_ENOUGH || from < since || (asks !== null && isEntering(asks));
}

/** For a letter, that has no place of its own. */
export function isEarlyKey(button: Element, { timeStamp }: KeyboardEvent): boolean {
  return isEarly(button, timeStamp);
}

/** Where the time for a double click is set very long, the next answer in the same place still has to count. */
const LONGEST_DOUBLE = 1000;

export function holdEarlyClicks() {
  /** The press that a click can come from, and when the first of its quick clicks was. */
  let press: { at: number; from: number } | null = null;
  let last = { at: -Infinity, from: 0 };
  document.addEventListener(
    'mousedown',
    ({ button, detail, timeStamp: at }) => {
      if (button !== 0) return;
      // The system counts the clicks, so its own time for a double click holds here too.
      press = last = { at, from: detail > 1 && at - last.at <= LONGEST_DOUBLE ? last.from : at };
    },
    true,
  );
  // A click comes at once after this. After a drag or on a scroll bar there is none.
  document.addEventListener('mouseup', () => void setTimeout(() => (press = null)), true);
  document.addEventListener(
    'click',
    (event) => {
      const { target, detail, timeStamp } = event;
      const { at, from } = (detail > 0 && press) || { at: timeStamp, from: timeStamp }; // Enter, Space and a screen reader press nothing down.
      if (!(target instanceof Element) || target.closest('[data-steps]') || !isEarly(target, at, from)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    },
    true,
  );
}
