import { isRecord } from '../lib/check.ts';
import { savedStore } from '../lib/saved.ts';

/** The names for a new branch that the user typed and that Accept did not use yet, by chat. A newer result can suggest another one, and this one stays. Kept over a restart. */
export const typedBranches = savedStore<Record<string, string>>('branch-names', {}, (saved) =>
  isRecord(saved) && Object.values(saved).every((name) => typeof name === 'string') ? (saved as Record<string, string>) : null,
);

/** Without a name, the suggestion counts again. */
export const typeBranch = (chatId: string, name: string) =>
  typedBranches.set((now) => ({ ...Object.fromEntries(Object.entries(now).filter(([id]) => id !== chatId)), ...(name.trim() && { [chatId]: name }) }));
