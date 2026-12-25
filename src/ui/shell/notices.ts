import { goToAsk, openChat } from '../chat/actions.ts';
import { engineState, subscribe } from '../client.ts';
import { isRecord } from '../lib/check.ts';
import { savedStore } from '../lib/saved.ts';
import { createStore } from '../lib/store.ts';
import { isInView, openTab, workspace } from '../panes/workspace.ts';
import { nameIn } from '../plugins/registry.ts';
import { firstNeed, Teller } from './news.ts';

// A notification of the system when an agent needs the user or is done, while the user looks elsewhere.

export const notices = savedStore('notices', { isOn: true }, (saved) => (isRecord(saved) && typeof saved.isOn === 'boolean' ? { isOn: saved.isOn } : null));

/** Whether the system refused to show the last one. */
export const areRefused = createStore(false);

/** What comes within this time is told together, and what is over by then is not told at all. */
const TOGETHER = 700;

let isFront = false;

const isSeen = (chatId: string) => isFront && isInView('chat', chatId);

export function followNotices() {
  const teller = new Teller(engineState().chats);
  let timer: ReturnType<typeof setTimeout> | undefined;

  const tell = () => {
    timer = undefined;
    const notice = teller.tell(engineState().chats, isSeen);
    if (notice && notices.get().isOn) window.puffin.notify(notice);
  };
  const follow = () => {
    const { chats, connection } = engineState();
    if (connection !== 'online') return;
    if (teller.isOver(chats, isSeen)) window.puffin.notify(null);
    if (teller.hasNews(chats, isSeen)) timer ??= setTimeout(tell, TOGETHER);
  };

  subscribe(follow);
  workspace.subscribe(follow);
  notices.subscribe(() => {
    if (!notices.get().isOn) window.puffin.notify(null);
  });
  window.puffin.onSystem((event) => {
    switch (event.type) {
      case 'front':
        isFront = event.isFront;
        return follow();
      case 'notice-shown':
        return areRefused.set(!event.isShown);
      case 'notice-clicked':
        return 'chatId' in event.opens ? goToNews(event.opens.chatId) : void openTab(nameIn(event.opens.pluginId, event.opens.tabId), event.opens.about);
    }
  });
}

/** The question itself when it is still there, or else the chat. */
function goToNews(chatId: string) {
  const chat = engineState().chats.get(chatId);
  if (!chat) return;
  const itemId = firstNeed(chat);
  if (itemId) goToAsk(chatId, itemId);
  else openChat(chatId);
}
