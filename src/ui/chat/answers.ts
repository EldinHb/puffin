import { answeredBy, type ChatState } from '../../protocol/index.ts';
import { engineState } from '../client.ts';
import { isTextRecord } from '../lib/check.ts';
import { savedStore } from '../lib/saved.ts';
import { drafts, setDraft } from './drafts.ts';

// Which question the words in a reply box answer. Only the one that the box asked for when the user began to write: what
// they wrote before it came was not about it, and waits as any other message.

/** By chat, the question that the box asked for when its draft began. */
const answers = savedStore<Record<string, string>>('answers-to', {}, (saved) => (isTextRecord(saved) ? saved : null));

/** What an agent that has a turn can stand still for. */
export const ofLastTurn = ({ turns, items }: ChatState) => {
  const last = turns.at(-1);
  return last?.state === 'working' ? items.filter(({ turnId }) => turnId === last.id) : [];
};

/** The question that the box of this chat asks for now. */
export const askedIn = (chat: ChatState | undefined) => (chat ? answeredBy(ofLastTurn(chat)) : null);

/** What the user types in the box of a chat. */
export function typeDraft(key: string, text: string) {
  if (!drafts.get()[key]) {
    const asked = askedIn(engineState().chats.get(key));
    answers.set((all) => ({ ...Object.fromEntries(Object.entries(all).filter(([one]) => one !== key)), ...(asked && { [key]: asked.id }) }));
  }
  setDraft(key, text);
}

/** What a message that is sent now answers. With files alone it is what the box says at that moment. */
export function answerOf(chatId: string, text: string): string | undefined {
  const asked = askedIn(engineState().chats.get(chatId))?.id;
  return text && answers.get()[chatId] !== asked ? undefined : asked;
}
