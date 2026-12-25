import { chatStatus, type ChatState, type Status } from '../../protocol/index.ts';

// Chats that a schedule started. A run is an ordinary chat, but nobody asked for it a moment ago.

const didNothing = (run: ChatState) => {
  const turn = run.turns.at(-1);
  return chatStatus(run).state === 'done' && !run.items.some((item) => item.kind === 'result' && item.turnId === turn?.id);
};

export const runStatus = (run: ChatState): Status => (didNothing(run) ? { ...chatStatus(run), text: 'Nothing changed' } : chatStatus(run));

/** Nothing to tell: the run came by itself and changed nothing. What the user wrote in it later does count. */
export const isQuietRun = (chat: ChatState) => chat.chat.schedule !== undefined && chat.turns.at(-1)?.number === 1 && didNothing(chat);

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
