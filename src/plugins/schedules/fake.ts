import { readFileSync } from 'node:fs';
import { schedulesPlugin, systemClock } from './engine.ts';

/**
 * The real one, because it only starts chats, with a clock that can be moved: the file in
 * PUFFIN_FAKE_CLOCK holds how many milliseconds it is ahead. It looks often, and a jump counts as sleep.
 */
export const fakeSchedules = () =>
  schedulesPlugin({
    ...systemClock,
    now: () => Date.now() + ahead(),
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
