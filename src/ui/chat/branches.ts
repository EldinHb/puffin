import { useEffect } from 'react';
import type { BranchesOf } from '../../protocol/index.ts';
import { onBack, onBranches, request } from '../client.ts';
import { isRecord } from '../lib/check.ts';
import { savedStore } from '../lib/saved.ts';
import { createStore, useStore } from '../lib/store.ts';

// The branches that the work of a chat can go to, and the name that the user typed for a new one.

/** By chat. Null when the engine cannot say it now. */
const known = createStore<Record<string, BranchesOf[] | null | undefined>>({});
/** How many cards look at it, by chat. */
const followed = new Map<string, number>();
/** Of the last question, so that an older answer does not take its place. */
const asked = new Map<string, number>();

async function ask(chatId: string, looks: boolean) {
  const number = (asked.get(chatId) ?? 0) + 1;
  asked.set(chatId, number);
  const answer = await request('loadBranches', { chatId, looks }).then(({ repositories }) => repositories, () => null);
  if (asked.get(chatId) === number) known.set((now) => ({ ...now, [chatId]: answer ?? now[chatId] ?? null }));
}

/** What this computer knows comes at once, and after it what the remote says. */
async function open(chatId: string) {
  await ask(chatId, false);
  await ask(chatId, true);
}

onBranches((chatId) => followed.has(chatId) && void ask(chatId, false));
onBack(() => {
  for (const chatId of followed.keys()) void open(chatId);
});

/** Undefined until the engine said it. */
export function useBranches(chatId: string, isWanted: boolean): BranchesOf[] | null | undefined {
  useEffect(() => {
    if (!isWanted) return;
    const count = followed.get(chatId) ?? 0;
    followed.set(chatId, count + 1);
    if (!count) void open(chatId);
    return () => {
      const left = followed.get(chatId)! - 1;
      if (left) followed.set(chatId, left);
      else followed.delete(chatId);
    };
  }, [chatId, isWanted]);
  return useStore(known, (all) => all[chatId]);
}

/** Such as after a push, of which only the remote knows. */
export const lookAtBranches = (chatId: string) => ask(chatId, true);

/** The names for a new branch that the user typed and that Accept did not use yet, by chat. A newer result can suggest another one, and this one stays. Kept over a restart. */
export const typedBranches = savedStore<Record<string, string>>('branch-names', {}, (saved) =>
  isRecord(saved) && Object.values(saved).every((name) => typeof name === 'string') ? (saved as Record<string, string>) : null,
);

/** Without a name, the suggestion counts again. */
export const typeBranch = (chatId: string, name: string) =>
  typedBranches.set((now) => ({ ...Object.fromEntries(Object.entries(now).filter(([id]) => id !== chatId)), ...(name.trim() && { [chatId]: name }) }));
