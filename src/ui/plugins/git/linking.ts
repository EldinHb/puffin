import { MOST_LINKS, type Source } from '../../../protocol/index.ts';
import { newTabOf, openChat, openNewChat } from '../../chat/actions.ts';
import { choices, choose, drafts, lastChoice, resolve, setDraft } from '../../chat/drafts.ts';
import { linksOf, nameOf, namesOf, setLinks, together } from '../../chat/linked.ts';
import { writeOn } from '../../chat/prompts.ts';
import { engineState, useEngine } from '../../client.ts';
import { drawNow, focusInside, panelElement } from '../../lib/focus.ts';
import { createStore, useStore } from '../../lib/store.ts';
import { isTabInView, tabById, workspace, type Tab } from '../../panes/workspace.ts';
import { memory, say, showSnack, undo, undos, type Undo } from '../../shell/state.ts';
import { whereNow } from '../where.ts';
import { learn, read } from './github.ts';
import { takeOut } from './take-out.ts';

// Issues and pull requests that go with a message. The user says what should happen with them.

const keyOf = (tab: Tab) => tab.about ?? tab.id;

/** All that the message in this tab can be about: of the project, and of the chat. */
export function repositoriesAt(tab: Tab): string[] {
  const state = engineState();
  const chat = state.chats.get(tab.about ?? '')?.chat;
  const start = resolve(state, choices.get()[tab.id] ?? lastChoice.get());
  const project = chat ? state.projects.find(({ id }) => id === chat.projectId) : start.project;
  return [...new Set([...(project?.repositories ?? []), ...(chat ?? start).repositories].map(({ repositoryId }) => repositoryId))];
}

/** The project in which a chat about this repository starts: the one in view when it has it, or else the one that has only it. */
export function projectWith(repositoryId: string) {
  const has = engineState().projects.filter(({ repositories }) => repositories.some((one) => one.repositoryId === repositoryId));
  const now = whereNow().project?.id;
  return has.find(({ id }) => id === now) ?? has.find(({ repositories }) => repositories.length === 1) ?? has[0] ?? null;
}

/** What Puffin writes for the user in a new chat. */
function firstWords(all: Source[]): string {
  const [issues, pulls] = [all.filter(({ kind }) => kind === 'issue').length, all.filter(({ kind }) => kind === 'pull-request').length];
  if (issues && pulls) return `Look at ${issues > 1 ? 'these issues' : 'this issue'} and ${pulls > 1 ? 'these pull requests' : 'this pull request'}.`;
  if (issues) return issues > 1 ? 'Solve these issues.' : 'Solve this issue.';
  return pulls ? (pulls > 1 ? 'Look at these pull requests.' : 'Look at this pull request.') : '';
}

/** Words that Puffin wrote for the links stay right. Those of the user stay as they are. */
export function changeLinks(key: string, next: Source[]) {
  const before = firstWords(linksOf(key));
  setLinks(key, next);
  if (before && drafts.get()[key] === before) setDraft(key, firstWords(next));
}

export const isFull = (key: string) => linksOf(key).length >= MOST_LINKS;

/** A new chat that takes it along. The user says what should happen with it, and sends it. */
export function talkAbout(source: Source, repositoryId: string) {
  const { id } = openNewChat();
  const project = projectWith(repositoryId);
  if (project) choose(id, { projectId: project.id });
  const before = linksOf(id);
  const others = before.filter(({ url }) => url !== source.url);
  changeLinks(id, [source]);
  if (!drafts.get()[id]?.trim()) setDraft(id, firstWords([source]));
  writeOn(tabById(id)!);
  if (others.length) showSnack(`This chat is about ${namesOf([source])} now, and not about ${namesOf(others)}.`, { name: `Add ${namesOf(others)} again`, run: () => changeLinks(id, together([...before, source]).slice(0, MOST_LINKS)) });
}

/** The chat that the user had in view last, or a new one that did not start, when it can be about this repository. */
function chatFor(repositoryIds: string[]): Tab | null {
  const { recent } = memory.get();
  const age = (tab: Tab) => (isTabInView(tab.id) ? -1 : tab.about && recent.includes(`chat:${tab.about}`) ? recent.indexOf(`chat:${tab.about}`) : recent.length);
  const isIt = (tab: Tab) => {
    if (tab.kind !== 'chat') return false;
    if (tab.about === null && tab !== newTabOf()) return false; // One whose message is on its way, or that makes a plugin.
    const chat = tab.about === null ? null : engineState().chats.get(tab.about)?.chat;
    return chat !== undefined && !chat?.byItself && repositoriesAt(tab).some((id) => repositoryIds.includes(id));
  };
  return workspace.get().tabs.filter(isIt).sort((a, b) => age(a) - age(b))[0] ?? null;
}

export function useChatFor(repositoryIds: string[]): Tab | null {
  useStore(workspace);
  useStore(memory);
  useStore(choices);
  useEngine((state) => state.projects);
  return chatFor(repositoryIds);
}

/** In words, for a button. */
export const chatName = ({ about }: Tab) => (about === null ? 'the new chat' : `“${engineState().chats.get(about)?.chat.title ?? ''}”`);

/** With the next message there. */
export function addToChat(tab: Tab, source: Source) {
  const key = keyOf(tab);
  const shown = tab.about === null ? openNewChat() : openChat(tab.about);
  const all = linksOf(key);
  if (!all.some(({ url }) => url === source.url)) {
    if (isFull(key)) return showSnack(`${nameOf(source)} was not added, because a message can have ${MOST_LINKS} links.`);
    learn(source);
    changeLinks(key, [...all, source]);
    say(`${nameOf(source)} goes with your next message in ${chatName(tab)}`);
  }
  writeOn(shown);
}

export function leaveOutLink(tabId: string, key: string, source: Source) {
  changeLinks(key, linksOf(key).filter(({ url }) => url !== source.url));
  say(`${nameOf(source)} is left out`);
  focusInside(tabId);
}

// ---- Pasted ----

/** The last one, for as long as the user did not type on. */
let pasted: { key: string; draft: string; way: Undo } | null = null;

/** Command Z right after an address became a link gives the address back. */
export function undoPaste(key: string): boolean {
  if (pasted?.key !== key || !undos.get().includes(pasted.way) || (drafts.get()[key] ?? '') !== pasted.draft) return false;
  undo(pasted.way);
  return true;
}

/** A pasted address becomes the issue itself, when it is of this project and can be read. Until then, and otherwise, it stays the text that it is. `at` is where in the text it was pasted. */
export async function takeAlong(tabId: string, address: string, at: number) {
  const before = tabById(tabId);
  const found = before && (await read(address, repositoriesAt(before)).catch(() => null));
  const tab = tabById(tabId);
  if (!found || !tab) return;
  const key = keyOf(tab);
  const draft = drafts.get()[key];
  const links = linksOf(key);
  const isThere = links.some(({ url }) => url === found.source.url);
  const ids = found.repositoryIds ?? (found.repositoryId ? [found.repositoryId] : []);
  if (!draft?.includes(address) || !repositoriesAt(tab).some((id) => ids.includes(id))) return;
  if (!isThere && isFull(key)) return showSnack(`This address stays text, because a message can have ${MOST_LINKS} links.`);
  learn(found.source);
  changeLinks(key, together([...links, found.source]));
  // Who types on, also somewhere else, is not disturbed: the focus stays, and the cursor too.
  const box = panelElement(tabId)?.querySelector<HTMLTextAreaElement>('textarea[data-first]');
  const selected = [box?.selectionStart ?? draft.length, box?.selectionEnd ?? draft.length] as const;
  const { text: left, selection } = takeOut(draft, address, at, selected);
  setDraft(key, left);
  drawNow();
  box?.setSelectionRange(...selection);
  const giveBack = () => {
    if (!linksOf(key).some(({ url }) => url === found.source.url)) return showSnack('That link is not in your message any more.');
    if (!isThere) setLinks(key, linksOf(key).filter(({ url }) => url !== found.source.url));
    const now = drafts.get()[key] ?? '';
    setDraft(key, now === left ? draft : [now, address].filter(Boolean).join(' '));
    focusInside(tabById(tabId)?.id ?? tabId);
    if (now === left && box?.isConnected) box.setSelectionRange(...selected);
  };
  const way = { name: 'Give the text back', run: giveBack };
  pasted = { key, draft: left, way };
  showSnack(`The address you pasted is a link to ${namesOf([found.source])} now.`, way);
}

// ---- Chosen from a list ----

/** The tab for whose message the user chooses. */
export const choosing = createStore<{ tabId: string; key: string; repositoryIds: string[] } | null>(null);

export function chooseLinks(tabId: string) {
  const tab = tabById(tabId);
  if (tab) choosing.set({ tabId, key: keyOf(tab), repositoryIds: repositoriesAt(tab) });
}
