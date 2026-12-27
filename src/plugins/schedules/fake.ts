import { readFileSync } from 'node:fs';
import { schedulesPlugin, systemClock } from './engine.ts';

/** A clock that can be moved: the file in PUFFIN_FAKE_CLOCK holds how many milliseconds it is ahead. */
export const fakeClock = { ...systemClock, now: () => Date.now() + ahead() };

/** The real one, because it only starts chats, with that clock. It looks often, and a jump counts as sleep. */
export const fakeSchedules = () =>
  schedulesPlugin({
    ...fakeClock,
    every: (look) => {
      const timer = setInterval(() => void look(), 250);
      return () => clearInterval(timer);
    },
  });

function ahead(): number {
  try {
    return Number(readFileSync(process.env.PUFFIN_FAKE_CLOCK!, 'utf8')) || 0;
  } catch {
    return 0;
  }
}
