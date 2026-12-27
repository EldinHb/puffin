import type { browser as contract } from '../../../plugins/browser/contract.ts';
import { ProblemError, toProblem, type BrowserEvent, type BrowserMethod, type BrowserParams, type BrowserResult, type Page } from '../../../protocol/index.ts';
import { engineState, subscribe } from '../../client.ts';
import { isRecord } from '../../lib/check.ts';
import { focusInside, panelElement } from '../../lib/focus.ts';
import { createStore } from '../../lib/store.ts';
import { activeTab, close, findNearby, findTab, openQuietly, openTab, retarget, tabById } from '../../panes/workspace.ts';
import { showSnack, undos } from '../../shell/state.ts';
import { keepFor, keptOf } from '../kept.ts';
import { linkTo } from '../link.ts';
import { pluginsOn } from '../registry.ts';
import { passOn, takeKeys } from '../view-keys.ts';
import { whereNow } from '../where.ts';

// The pages of the browser. They live in the app, and this follows them.

export const link = linkTo<typeof contract>('browser');
export const PAGE = 'browser.page';

/** Null before the app told which there are. */
export const pages = createStore<ReadonlyMap<string, Page> | null>(null);
export const pageOf = (id: string) => pages.get()?.get(id);

export async function browse<M extends BrowserMethod>(method: M, params: BrowserParams<M>): Promise<BrowserResult<M>> {
  const reply = await window.puffin.browse(method, params);
  if (reply.ok) return reply.value;
  throw new ProblemError(reply.problem.code, reply.problem.message, reply.problem.fix);
}

/** For what cannot fail in a way that the user has to know, such as when the page is just gone. */
export const tell = <M extends BrowserMethod>(method: M, params: BrowserParams<M>) => void browse(method, params).catch(() => {});

// ---- What a tab keeps, for a new page after a restart ----

export interface Origin {
  projectId: string;
  /** Null for a page of the user alone. */
  chatId: string | null;
}

interface KeptPage extends Origin {
  address: string;
  /** What its tab says until the page is there again. */
  title: string;
}

export function keptPage(id: string): KeptPage | null {
  const kept = keptOf(PAGE, id);
  if (!isRecord(kept) || typeof kept.projectId !== 'string' || typeof kept.address !== 'string') return null;
  return { projectId: kept.projectId, chatId: typeof kept.chatId === 'string' ? kept.chatId : null, address: kept.address, title: typeof kept.title === 'string' ? kept.title : '' };
}

const keepPage = (id: string, { projectId, chatId, address, title }: KeptPage) => keepFor(PAGE, id, { projectId, chatId, address, title });

/** Whether its project and its chat are still there. */
export function isOriginThere({ projectId, chatId }: Origin) {
  const { projects, chats } = engineState();
  return projects.some(({ id }) => id === projectId) && (chatId === null || chats.has(chatId));
}

// ---- Opening ----

const put = (page: Page) => pages.set((now) => new Map(now).set(page.id, page));

export const pageOfChat = (chatId: string) => [...(pages.get()?.values() ?? [])].filter((page) => page.chatId === chatId).at(-1);

/** What a new page can be of: the chat in view, whose agent then uses it too, or the user alone. */
export function originsNearby(): Origin[] {
  const { kind, about } = activeTab();
  const id = kind === 'chat' ? about : kind === PAGE ? (pageOf(about!) ?? keptPage(about!))?.chatId : null;
  const chat = engineState().chats.get(id ?? '')?.chat;
  const projectId = chat?.projectId ?? whereNow().project?.id;
  if (!projectId) return [];
  return [...(chat ? [{ projectId, chatId: chat.id }] : []), { projectId, chatId: null }];
}

export const NO_PROJECT = 'Open a folder first.';

/** Nothing was opened in it yet, so it does as well as a new one. */
function isEmpty(id: string, projectId: string) {
  const page = pageOf(id);
  if (!page) return false;
  return page.projectId === projectId && page.chatId === null && !page.address && !page.isLoading && !page.problem && !page.refused;
}

/** A chat has one page that the user and its agent share, so that one is shown when it is there. */
export async function openPage(origin: Origin, { isBeside = false } = {}) {
  try {
    const { projectId, chatId } = origin;
    const empty = chatId === null ? findNearby(PAGE, (id) => isEmpty(id, projectId), { isAnywhere: isBeside }) : undefined;
    const known = chatId === null ? pageOf(empty?.about ?? '') : pageOfChat(chatId);
    const page = known ?? (await browse('open', origin)).page;
    if (!known) {
      put(page);
      keepPage(page.id, page);
    }
    focusInside(openTab(PAGE, page.id, { isBeside }).id);
  } catch (error) {
    const { message, fix } = toProblem(error);
    showSnack([message, fix].filter(Boolean).join(' '));
  }
}

export const canBrowse = () => pluginsOn().some(({ id }) => id === 'browser');

/** Where a link ended after its first load, because many sites send you on. Null until then. */
const landed = new Map<string, { wanted: string; at: string | null }>();
const opening = new Set<string>();

function shows(id: string, wanted: string, projectId: string) {
  const page = pageOf(id) ?? keptPage(id);
  if (page?.projectId !== projectId) return false;
  const link = landed.get(id);
  return page.address === wanted || (link?.wanted === wanted && (link.at === null || link.at === page.address));
}

/** What a link leads to, beside the tab that it is in. It is a page of the user alone, so no agent can use it. When it is open already, that tab shows. */
export async function openAddress(address: string, projectId: string) {
  const wanted = new URL(address).href;
  if (opening.has(wanted)) return; // Two clicks.
  const open = findNearby(PAGE, (id) => shows(id, wanted, projectId), { isAnywhere: true });
  if (open) return focusInside(openTab(PAGE, open.about).id);
  opening.add(wanted);
  try {
    const empty = findNearby(PAGE, (id) => isEmpty(id, projectId), { isAnywhere: true })?.about;
    if (empty) await browse('go', { pageId: empty, address: wanted });
    const page = empty ? null : (await browse('open', { projectId, chatId: null, address: wanted })).page;
    const id = empty ?? page!.id;
    landed.set(id, { wanted, at: null });
    if (page) {
      if (!pageOf(id)) put(page);
      keepPage(id, { ...page, address: page.address || wanted });
    }
    focusInside(openTab(PAGE, id, { isBeside: true }).id);
  } catch (error) {
    const { message, fix } = toProblem(error);
    showSnack([message, fix].filter(Boolean).join(' '));
  } finally {
    opening.delete(wanted);
  }
}

const reviving = new Set<string>();

/** A tab of before the restart gets a page again, at the same address. */
export async function revive(tabId: string, id: string) {
  const kept = keptPage(id);
  if (!kept || reviving.has(tabId)) return;
  reviving.add(tabId);
  try {
    const { projectId, chatId, address } = kept;
    const { page } = await browse('open', { projectId, chatId, ...(address && { address }) });
    if (tabById(tabId)?.about !== id) return tell('close', { pageId: page.id }); // It was closed meanwhile.
    if (!pageOf(page.id)) put(page);
    keepPage(page.id, kept);
    keepFor(PAGE, id, undefined);
    retarget(tabId, page.id);
  } finally {
    reviving.delete(tabId);
  }
}

/** Where a page is in the window. */
export function bodyOf(pageId: string) {
  const tab = findTab(PAGE, pageId);
  return tab && panelElement(tab.id)?.querySelector<HTMLElement>('.webbody');
}

// ---- Following ----

function onEvent(event: BrowserEvent) {
  if (event.type === 'page') {
    const { page } = event;
    put(page);
    const kept = keptPage(page.id);
    const link = landed.get(page.id);
    if (link?.at === null && page.address && !page.isLoading) link.at = page.address;
    if (page.address && !page.isLoading && (page.address !== kept?.address || page.title !== kept.title)) keepPage(page.id, page);
  } else if (event.type === 'opened') {
    const { page, from } = event;
    put(page);
    keepPage(page.id, page);
    if (from !== null) {
      const tab = findTab(PAGE, from);
      if (tab) openTab(PAGE, page.id, { beside: tab.id });
    } else {
      const tab = findTab('chat', page.chatId);
      if (tab) openQuietly(PAGE, page.id, tab.id);
    }
  } else if (event.type === 'closed') {
    const tab = findTab(PAGE, event.pageId);
    pages.set((now) => new Map([...(now ?? [])].filter(([id]) => id !== event.pageId)));
    keepFor(PAGE, event.pageId, undefined);
    landed.delete(event.pageId);
    if (tab) close(tab.id);
  }
}

/** Pages go with their chat, once that cannot be brought back, and all of them with the plugin. */
function closeGone() {
  const { connection, plugins } = engineState();
  if (connection !== 'online' || !plugins.length) return;
  const isOn = canBrowse();
  const canComeBack = ({ projectId, chatId }: Origin) => undos.get().some((undo) => (chatId === null ? undo.projectId === projectId : undo.chatIds?.includes(chatId)));
  for (const page of pages.get()?.values() ?? []) {
    if (!isOn || (!isOriginThere(page) && !canComeBack(page))) tell('close', { pageId: page.id });
  }
}

/** Longer than it takes to offer Undo after a chat went. */
const SETTLED = 2000;
let settling: ReturnType<typeof setTimeout> | undefined;
const closeSoon = () => {
  settling ??= setTimeout(() => {
    settling = undefined;
    closeGone();
  }, SETTLED);
};

/** Once, before the panes are drawn. */
export function followBrowser(onOther: (event: BrowserEvent) => void) {
  takeKeys((taken) => tell('keys', { taken }));
  window.puffin.onBrowser((event) => {
    onEvent(event);
    if (event.type === 'focused' || event.type === 'key') passOn(bodyOf(event.pageId), event);
    onOther(event);
  });
  void browse('pages', {}).then(
    ({ pages: all }) => pages.set((now) => new Map([...all.map((page) => [page.id, page] as const), ...(now ?? [])])),
    () => pages.set((now) => now ?? new Map()),
  );
  for (const one of [{ subscribe }, undos, pages]) one.subscribe(closeSoon);
}
