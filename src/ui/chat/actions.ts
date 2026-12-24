import { ProblemError, toProblem, type Problem } from '../../protocol/index.ts';
import { engineState, request } from '../client.ts';
import { drawNow, focusInside, panelElement } from '../lib/focus.ts';
import { flash } from '../lib/motion.ts';
import { createStore } from '../lib/store.ts';
import { activeTab, close, findTab, openTab, retarget, tabById, type Tab } from '../panes/workspace.ts';
import { remember, side, showSnack } from '../shell/state.ts';
import { addToDraft, choices, choose, drafts, forgetDraft, lastChoice, resolve, setDraft } from './drafts.ts';

/** What went wrong with the last thing the user asked for, by draft key. Shown at the message box. */
export const problems = createStore<Record<string, Problem | undefined>>({});

export const setProblem = (key: string, problem: Problem | undefined) =>
  problems.set((now) => (now[key] === problem ? now : { ...now, [key]: problem }));

/** The question whether to trust the folder of this chat, when it is on screen. */
function trustCard(key: string) {
  const tab = tabById(key) ?? findTab('chat', key);
  return tab && panelElement(tab.id)?.querySelector('.trust');
}

/** Does something with the engine for one chat, and shows at its message box what went wrong. */
export async function attempt(key: string, work: () => Promise<unknown>): Promise<boolean> {
  setProblem(key, undefined);
  const wasAsked = Boolean(trustCard(key));
  try {
    await work();
    return true;
  } catch (error) {
    const problem = toProblem(error);
    const card = problem.code === 'not-trusted' && trustCard(key);
    if (card) {
      flash(card);
      card.querySelector<HTMLElement>('button')?.focus();
    }
    // A question that was there already needs no words. A new one does: the folder changed.
    if (!card || !wasAsked) setProblem(key, problem);
    return false;
  }
}

export function openChat(chatId: string) {
  const tab = openTab('chat', chatId);
  remember(`chat:${chatId}`);
  return tab;
}

/** Opens an empty chat, or goes to the one that is open. It starts in the project of the chat in view. */
export function newChat() {
  const from = activeTab();
  const projectId = from.kind === 'chat' && from.about ? engineState().chats.get(from.about)?.chat.projectId : undefined;
  const wasOpen = findTab('chat', null);
  const tab = openTab('chat', null);
  if (projectId && !wasOpen) choose(tab.id, { projectId });
  focusInside(tab.id);
}

export const isUntouched = (tab: Tab) => tab.kind === 'chat' && tab.about === null && !drafts.get()[tab.id];

/** Closes a tab. Text in a chat that never started would be lost, so that can be undone. */
export function closeTab(tab: Tab) {
  const text = tab.about === null ? drafts.get()[tab.id] : undefined;
  const choice = choices.get()[tab.id];
  close(tab.id);
  if (tab.about !== null) return;
  forgetDraft(tab.id);
  if (!text) return;
  showSnack('You closed a message you had not sent.', () => {
    const again = openTab('chat', null);
    addToDraft(again.id, text);
    if (choice) choose(again.id, choice);
    focusInside(again.id);
  });
}

/** Shows the system's folder dialog and makes the folder a project. Null when the user cancels. */
export async function openFolder(): Promise<string | null> {
  const folder = await window.puffin.chooseFolder();
  return folder && (await request('addProject', { folder })).projectId;
}

/** Tabs that are starting a chat right now. A second Enter must not start another. */
const starting = new Set<string>();

export async function startChat(tabId: string) {
  const text = drafts.get()[tabId]?.trim();
  if (!text || starting.has(tabId)) return;
  const { project, agent, model, effortId } = resolve(engineState(), choices.get()[tabId] ?? lastChoice.get());
  starting.add(tabId);
  await attempt(tabId, async () => {
    if (!project) throw new ProblemError('invalid', 'Choose a folder first.', 'The agent works in that folder.');
    if (!agent || !model) throw new ProblemError('agent-unavailable', 'Puffin is still looking for agents.', 'Try again in a moment.');
    const isFirst = engineState().chats.size === 0;
    const { chatId } = await request('startChat', { projectId: project.id, agentId: agent.id, modelId: model.id, effortId, text });
    retarget(tabId, chatId);
    remember(`chat:${chatId}`);
    forgetDraft(tabId);
    if (isFirst) side.set((now) => ({ ...now, isOpen: true }));
  });
  starting.delete(tabId);
}

/** Sends the draft. The box is emptied at once, and gets its text back when sending fails. */
export async function sendDraft(chatId: string) {
  const text = drafts.get()[chatId]?.trim();
  if (!text) return;
  setDraft(chatId, '');
  const isSent = await attempt(chatId, () => request('sendMessage', { chatId, text }));
  if (!isSent) addToDraft(chatId, text);
}

export async function takeBack(chatId: string, messageId: string) {
  await attempt(chatId, async () => addToDraft(chatId, (await request('takeBackMessage', { chatId, messageId })).text));
}

export const stopTurn = (chatId: string) => attempt(chatId, () => request('stopTurn', { chatId }));

/** Removes a chat at once, and offers to bring it back. */
export async function removeChat(chatId: string) {
  const title = engineState().chats.get(chatId)?.chat.title ?? '';
  const wasOpen = findTab('chat', chatId) !== undefined;
  try {
    await request('removeChat', { chatId });
  } catch (error) {
    showSnack(toProblem(error).message);
    return;
  }
  const undo = async () => {
    try {
      await request('restoreChat', { chatId });
      if (wasOpen) openChat(chatId);
    } catch (error) {
      showSnack(toProblem(error).message);
    }
  };
  showSnack(`“${title}” is removed. Your files stay as they are.`, () => void undo());
}

/** Goes to something that waits for the user: opens its chat and focuses the first answer. */
export function goToAsk(chatId: string, itemId: string) {
  const tab = openChat(chatId);
  drawNow();
  // A chat that was not open yet is still on its way.
  const find = (triesLeft: number) => {
    const card = panelElement(tab.id)?.querySelector(`[data-item="${itemId}"]`);
    if (card) {
      card.scrollIntoView({ block: 'nearest' });
      flash(card);
      card.querySelector<HTMLElement>('button')?.focus({ preventScroll: true });
    } else if (triesLeft > 0) {
      requestAnimationFrame(() => find(triesLeft - 1));
    }
  };
  find(60);
}
