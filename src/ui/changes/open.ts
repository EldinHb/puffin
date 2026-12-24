import type { ResultItem } from '../../protocol/index.ts';
import { drafts, setDraft } from '../chat/drafts.ts';
import { drawNow, focusInside, panelElement } from '../lib/focus.ts';
import { createStore } from '../lib/store.ts';
import { openTab, retarget } from '../panes/workspace.ts';

// A tab with changes is about one result of one chat: "<chat>/<item>".

export const partsOf = (about: string | null) => (about ?? '').split('/') as [chatId: string, itemId: string];

/** The file that a tab has to go to as soon as it can. */
export const wanted = createStore<{ tabId: string; file: string | null } | null>(null);

export const fileKey = (repositoryId: string, path: string) => `${repositoryId}/${path}`;

/** Shows the changes beside the chat, at one file. A chat has one such tab, which goes along with it. */
export function openChanges({ chatId, id }: Pick<ResultItem, 'chatId' | 'id'>, repositoryId?: string, path?: string) {
  const about = `${chatId}/${id}`;
  const tab = openTab('changes', about, { isBeside: true, isIt: (one) => partsOf(one.about)[0] === chatId });
  if (tab.about !== about) retarget(tab.id, about);
  wanted.set({ tabId: tab.id, file: repositoryId && path ? fileKey(repositoryId, path) : null });
}

/** Puts a line in the reply box of the chat, for the user to say something about. */
export function talkAbout(chatId: string, place: string) {
  const tab = openTab('chat', chatId, { isBeside: true });
  const draft = drafts.get()[chatId]?.trimEnd();
  setDraft(chatId, `${draft ? `${draft}\n\n` : ''}${place}: `);
  drawNow();
  focusInside(tab.id);
  const box = panelElement(tab.id)?.querySelector('textarea');
  box?.setSelectionRange(box.value.length, box.value.length);
  if (box) box.scrollTop = box.scrollHeight;
}
