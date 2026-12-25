import { chatStatus, type ChatState, type Status } from '../../protocol/index.ts';

// Chats that a schedule started. A run is an ordinary chat, but nobody asked for it a moment ago.

/** The last turn that no team began by itself, and what its team did after it: together that is one piece of work. */
const lastWork = ({ turns }: ChatState) => turns.slice(Math.max(0, turns.findLastIndex(({ startedBy }) => startedBy !== 'team')));

const didNothing = (run: ChatState) => {
  const turns = lastWork(run);
  return chatStatus(run).state === 'done' && !run.items.some((item) => item.kind === 'result' && turns.some(({ id }) => id === item.turnId));
};

export const runStatus = (run: ChatState): Status => (didNothing(run) ? { ...chatStatus(run), text: 'Nothing changed' } : chatStatus(run));

/** Nothing to tell: the run came by itself and changed nothing. What the user wrote in it later does count. */
export const isQuietRun = (chat: ChatState) => chat.chat.schedule !== undefined && lastWork(chat)[0]?.number === 1 && didNothing(chat);

/** Without the runs that only the page of their schedule has: older ones that neither work nor need the user. */
export function withoutOldRuns(chats: ChatState[]): ChatState[] {
  const last = new Map<string, ChatState>();
  for (const one of chats) {
    const id = one.chat.schedule?.id;
    if (id && (last.get(id)?.chat.createdAt ?? -Infinity) < one.chat.createdAt) last.set(id, one);
  }
  return chats.filter((one) => {
    const id = one.chat.schedule?.id;
    return !id || last.get(id) === one || ['needs-you', 'working'].includes(chatStatus(one).state);
  });
}
