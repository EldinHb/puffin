import type { Item, Turn } from './records.ts';
import type { ChatState } from './state.ts';

/**
 * The turn that Continue goes on with, or null. The engine and the window both decide with this.
 *
 * It is the newest turn that was stopped or failed: the last one, or an earlier one after which the chat only answered,
 * such as a question. What came after it takes its place when it was stopped or failed too, and ends it when it has a
 * result, started a team, or went on by itself (with Continue, or with what a team wrote).
 *
 * Null also while a turn works, after the user dismissed it (`dismissContinue`), in a chat that Puffin runs by
 * itself, in the chat of a worker, and while a limit has its own way on: the question at the spending limit, and for
 * a last turn at a limit what `goOnLater` and `goOnWith` offer. `continueChat` also takes what a worker and such a
 * last turn need, and a stopped team goes on with it whether this is null or not.
 */
export function unfinishedTurn({ chat, turns, items }: Pick<ChatState, 'chat' | 'turns' | 'items'>): Turn | null {
  if (chat.byItself || chat.lead || items.some((item) => item.kind === 'limit' && item.state === 'open')) return null;
  for (let at = turns.length - 1; at >= 0; at--) {
    const turn = turns[at]!;
    if (turn.state === 'working') return null;
    if (turn.state !== 'done') {
      const hasOwnWay = at === turns.length - 1 && (turn.stoppedBy === 'limit' || turn.problem?.code === 'agent-at-limit');
      return hasOwnWay || turn.continueDismissed ? null : turn;
    }
    const own = items.filter((item) => item.turnId === turn.id);
    // Without words of the user it went on by itself, as a Continue also did before `continues` was written down.
    const isOnItsWay = turn.continues !== undefined || turn.startedBy === 'team' || !own.some((item) => item.kind === 'text' && item.from === 'user');
    if (isOnItsWay || own.some(beganWork)) return null;
  }
  return null;
}

const beganWork = (item: Item) => item.kind === 'result' || (item.kind === 'team' && item.answer?.isStarted === true);
