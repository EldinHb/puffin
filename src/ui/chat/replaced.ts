import type { ChatState } from '../../protocol/index.ts';
import { engineState } from '../client.ts';
import { isRecord } from '../lib/check.ts';
import { sharedStore } from '../lib/saved.ts';
import { useStore } from '../lib/store.ts';

// Files that the user changed in the copy of a chat, and that a way back replaced: bringing changes
// back, or undoing a rewind. The engine tells it once, so it is kept here until the chat goes on.

export interface SavedFile {
  path: string;
  place: string;
}

interface Replaced {
  at: number;
  files: SavedFile[];
}

const isFile = (one: unknown) => isRecord(one) && typeof one.path === 'string' && typeof one.place === 'string';
const isReplaced = (one: unknown) => isRecord(one) && typeof one.at === 'number' && Array.isArray(one.files) && one.files.every(isFile);

type All = Record<string, Replaced>;

/** By chat. */
const replaced = sharedStore<All>('replaced', {}, (saved) => (isRecord(saved) && Object.values(saved).every(isReplaced) ? (saved as unknown as All) : null));

/** What there still is to say in this chat. The next message means that the user went on. */
const stillSaid = (all: All, { chat, turns }: ChatState) => {
  const own = all[chat.id];
  return own && !turns.some(({ startedAt }) => startedAt > own.at) ? own : undefined;
};

/** The files that the engine did not name in the chat itself. */
export function useReplaced(chat: ChatState) {
  const own = stillSaid(useStore(replaced), chat);
  const files = own?.files.filter(({ place }) => !chat.items.some((item) => item.kind === 'step' && item.about?.includes(`“${place}”`)));
  return own && files?.length ? { ...own, files } : undefined;
}

export function tellReplaced(chatId: string, files: SavedFile[]) {
  if (!files.length) return;
  replaced.set((now) => {
    const { chats } = engineState();
    const current = Object.fromEntries(Object.entries(now).filter(([id]) => chats.has(id) && stillSaid(now, chats.get(id)!)));
    const before = current[chatId]?.files.filter(({ place }) => !files.some((one) => one.place === place)) ?? [];
    return { ...current, [chatId]: { at: Date.now(), files: [...before, ...files] } };
  });
}
