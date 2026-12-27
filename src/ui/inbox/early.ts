import { standsSince } from '../lib/arrivals.ts';
import { isEntering } from '../lib/motion.ts';
import { card, shownSince } from './inbox.ts';

// A second click, or a key, that was meant for what stood there before does nothing to what stands there now.
// This holds for everything in the Inbox, and for each card in a chat that asks something. Not for `data-steps`:
// that only goes from one thing to another, and stands where no answer does.

const LONG_ENOUGH = 400;
const ASKS = '.approval, .card.ask, .teamplan';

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

export function holdEarlyClicks() {
  let pressedAt: number | null = null;
  let beganAt = 0;
  document.addEventListener(
    'mousedown',
    ({ detail, timeStamp }) => {
      pressedAt = timeStamp;
      // The system counts the clicks, so its own time for a double click holds here too.
      if (detail < 2) beganAt = timeStamp;
    },
    true,
  );
  document.addEventListener(
    'click',
    (event) => {
      const { target, timeStamp } = event;
      const [at, from] = pressedAt === null ? [timeStamp, timeStamp] : [pressedAt, beganAt]; // Enter, Space and a screen reader press nothing down.
      pressedAt = null;
      if (!(target instanceof Element) || target.closest('[data-steps]') || !isEarly(target, at, from)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    },
    true,
  );
}
