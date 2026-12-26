import { goToAsk, openChat } from '../chat/actions.ts';
import { engineState, onBack, request, subscribe } from '../client.ts';
import { isRecord } from '../lib/check.ts';
import { savedStore } from '../lib/saved.ts';
import { createStore } from '../lib/store.ts';
import { isInView, workspace } from '../panes/workspace.ts';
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
        return goToNews(event.chatId);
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
