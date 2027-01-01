import { answeredBy, type ChatState } from '../../protocol/index.ts';
import { engineState } from '../client.ts';
import { isTextRecord } from '../lib/check.ts';
import { sharedStore } from '../lib/saved.ts';

// Which question the words in a reply box answer. Only the one that the box asked for when the first words came in it,
// also when those were pasted or are a prompt: what was there before the question was not about it, and waits as any other message.

/** By chat, the question that the box asked for when its draft began. */
const answers = sharedStore<Record<string, string>>('answers-to', {}, (saved) => (isTextRecord(saved) ? saved : null));

/** What an agent that has a turn can stand still for. */
export const ofLastTurn = ({ turns, items }: ChatState) => {
  const last = turns.at(-1);
  return last?.state === 'working' ? items.filter(({ turnId }) => turnId === last.id) : [];
};

/** The question that the box of this chat asks for now. */
export const askedIn = (chat: ChatState | undefined) => (chat ? answeredBy(ofLastTurn(chat)) : null);

/** The draft of this chat begins. `answered` is for words that come back, which answer what they did before. */
export function beginDraft(key: string, answered: string | null = askedIn(engineState().chats.get(key))?.id ?? null) {
  if ((answers.get()[key] ?? null) === answered) return;
  answers.set((all) => ({ ...Object.fromEntries(Object.entries(all).filter(([one]) => one !== key)), ...(answered && { [key]: answered }) }));
}

/** What a message that is sent now answers. With files alone it is what the box says at that moment. */
export function answerOf(chatId: string, text: string): string | undefined {
  const asked = askedIn(engineState().chats.get(chatId))?.id;
  return text && answers.get()[chatId] !== asked ? undefined : asked;
}
