import { addUsage, type Usage } from '../../protocol/index.ts';
import type { TurnEvents, TurnInput } from './agent.ts';

/**
 * Does a turn in parts. An agent can get its settings, sandbox and folders only when it starts. So when
 * the user adds a repository it stops there, and goes on in the same session with everything of the
 * new one. `work` returns what to go on with then, or null when the turn is done.
 */
export async function inParts(turn: TurnInput, events: TurnEvents, work: (turn: TurnInput, events: TurnEvents) => Promise<string | null>) {
  let { session } = turn;
  let used: Usage | null = null;
  let before: Usage | null = null;
  const told: TurnEvents = {
    ...events,
    session: (id) => events.session((session = id)),
    usage: (usage) => events.usage((used = before ? addUsage(before, usage) : usage)),
  };
  for (let isFirst = true, next: string | null = null; isFirst || next !== null; isFirst = false) {
    before = used;
    next = await work(isFirst ? turn : { ...turn, prompt: next, session, isRewound: false }, told);
  }
}
