import { drawNow, focusInside, panelElement } from '../lib/focus.ts';
import { createStore } from '../lib/store.ts';
import { openTab } from '../panes/workspace.ts';
import { openChat } from './actions.ts';
import { namingIn } from './branches.ts';

// The panel with the branches of a chat: a tab beside it, about its id.

export const BRANCHES = 'branches';

/** The branch that a panel has to go to as soon as it can. */
export const wantedBranch = createStore<{ chatId: string; name: string } | null>(null);

/** At one branch when it came from there, and else at the top. */
export function openBranches(chatId: string, name?: string) {
  const tab = openTab(BRANCHES, chatId, { isBeside: true });
  if (name === undefined) focusInside(tab.id);
  else wantedBranch.set({ chatId, name });
}

/** To the open result of this chat, where the user gives a new branch its name. */
export function goToName(chatId: string) {
  const tab = openChat(chatId);
  namingIn.set(chatId);
  drawNow();
  // A chat that was not open yet is still on its way.
  const find = (triesLeft: number) => {
    const box = panelElement(tab.id)?.querySelector<HTMLInputElement>('.branchform input');
    if (!box) return void (triesLeft > 0 && requestAnimationFrame(() => find(triesLeft - 1)));
    box.scrollIntoView({ block: 'nearest' });
    box.focus({ preventScroll: true });
    box.select();
  };
  find(60);
}
