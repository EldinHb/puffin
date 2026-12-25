import type { Notice } from '../../protocol/index.ts';
import { goToAsk, openChat } from '../chat/actions.ts';
import { engineState, onBack, request, subscribe } from '../client.ts';
import { isRecord } from '../lib/check.ts';
import { savedStore } from '../lib/saved.ts';
import { createStore } from '../lib/store.ts';
import { isInView, openTab, workspace } from '../panes/workspace.ts';
import { drawable, nameIn, pluginsOn } from '../plugins/registry.ts';
import { firstNeed, newsOfChats, Teller, type News } from './news.ts';

// A notification of the system when an agent needs the user or is done, while the user looks elsewhere.

export const notices = savedStore('notices', { isOn: true }, (saved) => (isRecord(saved) && typeof saved.isOn === 'boolean' ? { isOn: saved.isOn } : null));

/** Whether the system refused to show the last one. */
export const areRefused = createStore(false);

/** What comes within this time is told together, and what is over by then is not told at all. */
const TOGETHER = 700;

let isFront = false;

const isSeen = (opens: Notice['opens']) => isFront && ('chatId' in opens ? isInView('chat', opens.chatId) : isInView(nameIn(opens.pluginId, opens.tabId), opens.about));

/** What the plugins that are on have to tell. Null for one that does not know yet. */
const newsOfPlugins = () =>
  pluginsOn().flatMap(({ id: pluginId, half }) => {
    if (!half.news) return [];
    const now = half.news.now();
    return [{ pluginId, now: now && now.map(({ tabId, about, ...news }): News => ({ ...news, id: `${pluginId}.${tabId} ${about}`, needsYou: true, opens: { pluginId, tabId, about } })) }];
  });

export function followNotices() {
  const teller = new Teller(newsOfChats(engineState().chats));
  /** Of these the first news came. What was there by then is not new. */
  const heard = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const newsNow = () => {
    const all = newsOfChats(engineState().chats);
    for (const { pluginId, now } of newsOfPlugins()) {
      if (!now) continue;
      if (!heard.has(pluginId)) teller.knows(now);
      heard.add(pluginId);
      all.push(...now);
    }
    return all;
  };
  const tell = () => {
    timer = undefined;
    const notice = teller.tell(newsNow(), isSeen);
    if (notice && notices.get().isOn) window.puffin.notify(notice);
  };
  const follow = () => {
    if (engineState().connection !== 'online') return;
    const now = newsNow();
    if (teller.isOver(now, isSeen)) window.puffin.notify(null);
    if (teller.hasNews(now, isSeen)) timer ??= setTimeout(tell, TOGETHER);
  };

  for (const { news } of drawable()) news?.subscribe(follow);
  subscribe(follow);
  workspace.subscribe(follow);
  notices.subscribe(() => {
    if (!notices.get().isOn) window.puffin.notify(null);
  });
  document.addEventListener('visibilitychange', () => tellInView(!document.hidden));
  // The engine takes a new connection for a window in view. Saying that would mean that the user did something.
  onBack(() => document.hidden && tellInView(false));
  window.puffin.onSystem((event) => {
    switch (event.type) {
      case 'front':
        if (event.isFront && !isFront) tellInView(true);
        isFront = event.isFront;
        return follow();
      case 'notice-shown':
        return areRefused.set(!event.isShown);
      case 'notice-clicked':
        return 'chatId' in event.opens ? goToNews(event.opens.chatId) : void openTab(nameIn(event.opens.pluginId, event.opens.tabId), event.opens.about);
    }
  });
}

/** The engine follows the disk for what is on the screen. */
function tellInView(isInView: boolean) {
  if (engineState().connection === 'online') request('setInView', { isInView }).catch(() => {}); // It looks by itself too.
}

/** The question itself when it is still there, or else the chat. */
function goToNews(chatId: string) {
  const chat = engineState().chats.get(chatId);
  if (!chat) return;
  const itemId = firstNeed(chat);
  if (itemId) goToAsk(chatId, itemId);
  else openChat(chatId);
}
