import { ProblemError, toProblem } from '../../protocol/index.ts';
import { engineState, request, subscribe } from '../client.ts';
import { isRecord } from '../lib/check.ts';
import { savedStore } from '../lib/saved.ts';
import { retarget } from '../panes/workspace.ts';
import { addToDraft } from './drafts.ts';

// Messages on their way to the engine. A message is always somewhere the user can see it: in the box,
// here, or in the chat. That also holds when the engine hangs, stops, or the app quits meanwhile.

export interface Sending {
  id: string;
  /** The chat, or the tab of a chat that is starting. */
  key: string;
  isNew: boolean;
  text: string;
  at: number;
}

export const sending = savedStore<Sending[]>('sending', [], (saved) =>
  Array.isArray(saved) && saved.every((one) => isRecord(one) && typeof one.key === 'string' && typeof one.text === 'string') ? (saved as Sending[]) : null,
);

const forget = (id: string) => sending.set((now) => now.filter((one) => one.id !== id));

const untilOnline = () =>
  new Promise<void>((resolve) => {
    if (engineState().connection === 'online') return resolve();
    const stop = subscribe(() => {
      if (engineState().connection !== 'online') return;
      stop();
      resolve();
    });
  });

/** The chat that has this message, after a lost connection left it open whether it arrived. */
async function findChatWith({ key, isNew, text, at }: Sending): Promise<string | null> {
  for (;;) {
    await untilOnline();
    try {
      const chats = [...engineState().chats.values()].filter(({ chat }) => (isNew ? chat.createdAt >= at : chat.id === key));
      for (const { chat } of chats) {
        await request('loadChat', { chatId: chat.id });
        const now = engineState().chats.get(chat.id);
        const said = now?.items.some((item) => item.kind === 'text' && item.from === 'user' && item.createdAt >= at && item.text === text);
        if (said || now?.chat.waiting.some((message) => message.createdAt >= at && message.text === text)) return chat.id;
      }
      return null;
    } catch (error) {
      if (toProblem(error).code !== 'offline') return null;
    }
  }
}

/** Sends a message with `work` and shows it as being sent until it is certain where it is. Returns the chat it is in. */
export async function deliver(key: string, text: string, isNew: boolean, work: () => Promise<string>): Promise<string> {
  const message: Sending = { id: crypto.randomUUID(), key, isNew, text, at: Date.now() };
  const wasOnline = engineState().connection === 'online';
  sending.set((now) => [...now, message]);
  try {
    return await work();
  } catch (error) {
    if (!wasOnline || toProblem(error).code !== 'offline') throw error;
    const chatId = await findChatWith(message);
    if (chatId) return chatId;
    throw new ProblemError('offline', 'Your message did not arrive.', 'Send it again.');
  } finally {
    forget(message.id);
  }
}

/** What was on its way when the app quit: it is in its chat, or goes back in the box. */
export function finishSending() {
  for (const message of sending.get()) {
    void findChatWith(message).then((chatId) => {
      if (chatId && message.isNew) retarget(message.key, chatId);
      if (!chatId && !message.isNew) addToDraft(message.key, message.text);
      forget(message.id);
    });
  }
}
