import type { Chat, Turn } from '../protocol/index.ts';
import type { Store } from './store.ts';

// A specialist remembers what it did in a chat for as long as that lives, also when its team is over. Each time that it is
// asked it is a new hidden chat, which begins beside the session of the one before. So two at the same time do not disturb each other.

/** The most of a last text that was given without a tool, in characters. */
const LONGEST_SAID = 8000;
/** Files that are named, of those that changed since then. */
const MOST_NAMED = 40;

export interface Memory {
  before: 'remembers' | 'fresh';
  /** Of the same agent, for "remembers". */
  session: string | null;
  /** What it said last, for when it does not remember. */
  said: string | null;
  /** When it was here. */
  at: number;
}

/** Of this specialist in the chat of this lead, when it was here before. A chat goes to another agent without the memory, because no agent can read that of another. */
export function memoryOf(store: Store, leadId: string, specialistId: string | undefined, agentId: string, name?: string, except?: string): Memory | null {
  if (specialistId === undefined) return null;
  const turns = new Set(store.turns(leadId).map(({ id }) => id));
  const were = store.workers(leadId).flatMap((chat) => {
    const last = store.lastTurn(chat.id);
    // What went away with a rewind did not happen.
    const isThere = chat.id !== except && chat.lead!.specialistId === specialistId && turns.has(store.item(chat.lead!.itemId)?.turnId ?? '');
    return isThere && last?.endedAt ? [{ chat, last, at: last.endedAt }] : [];
  }).sort((a, b) => a.at - b.at);
  // Of “Frontend” and “Frontend 2” each goes on with its own.
  const found = were.findLast(({ chat }) => chat.title === name) ?? were.at(-1);
  if (!found) return null;
  const session = found.chat.agentId === agentId ? store.session(found.chat.id) : null;
  return { before: session === null ? 'fresh' : 'remembers', session, said: lastSaid(store, found.chat, found.last), at: found.at };
}

function lastSaid(store: Store, { id, lead }: Chat, last: Turn): string | null {
  const item = store.item(lead!.itemId);
  if (item?.kind === 'look') return [item.answer, ...item.remarks.map((one) => `- ${one}`)].filter(Boolean).join('\n') || null;
  const done = store.tasks(lead!.chatId).flatMap(({ workerId, title, summary }) => (workerId === id && summary ? [`“${title}”: ${summary}`] : []));
  if (done.length) return done.at(-1)!;
  const text = store.itemsOfTurn(last.id).findLast((one) => one.kind === 'text' && one.from === 'agent');
  return text?.kind === 'text' && text.text ? text.text.slice(0, LONGEST_SAID) : null;
}

/** For the specialist, before what it is asked now. `changed` is null when nobody knows. */
export function memoryInWords({ before, said }: Pick<Memory, 'before' | 'said'>, changed: string[] | null): string {
  if (before === 'fresh') return ['You worked in this chat before, but you do not remember it any more.', ...(said ? [`This is the last that you said then:\n\n${said}`] : [])].join(' ');
  const files = changed?.length ? `These files changed since you began then, also by yourself: ${changed.slice(0, MOST_NAMED).join(', ')}${changed.length > MOST_NAMED ? ` and ${changed.length - MOST_NAMED} more` : ''}. Read them again before you go by them.` : changed ? 'No file changed since then.' : 'Files can have changed since then, so read them again before you go by them.';
  return `You worked in this chat before, and remember it. That is over: what you may do now, and in which folder, is in your instructions of now. ${files}`;
}
