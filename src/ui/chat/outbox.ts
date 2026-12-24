import { isRecord } from '../lib/check.ts';
import { savedStore } from '../lib/saved.ts';

// Messages that were sent and that the engine has not answered yet. They are kept over a restart, so
// that none is lost. Each has its own number, by which the engine knows one that it already has.

export interface Sent {
  id: string;
  chatId: string;
  text: string;
}

// Above the store, which reads what was saved at once.
const isSent = (one: unknown): one is Sent => isRecord(one) && ['id', 'chatId', 'text'].every((key) => typeof one[key] === 'string');

export const outbox = savedStore<Sent[]>('outbox', [], (saved) => (Array.isArray(saved) && saved.every(isSent) ? saved : null));

export function putInOutbox(chatId: string, text: string): Sent {
  const sent = { id: crypto.randomUUID(), chatId, text };
  outbox.set((now) => [...now, sent]);
  return sent;
}

export const takeFromOutbox = (id: string) => outbox.set((now) => now.filter((one) => one.id !== id));
