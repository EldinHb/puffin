import { focusInside } from '../lib/focus.ts';
import type { Notice, OpensTab, Summary } from '../../protocol/index.ts';
import { goToAsk, openChat } from '../chat/actions.ts';
import { engineState, onBack, request, subscribe } from '../client.ts';
import { focusCard, inbox, openInbox, openStretch } from '../inbox/inbox.ts';
import { summaryNotice } from '../inbox/stretches.ts';
import { isRecord } from '../lib/check.ts';
import { isFront, wakes } from '../lib/front.ts';
import { savedStore } from '../lib/saved.ts';
import { createStore } from '../lib/store.ts';
import { isInView, openTab, workspace } from '../panes/workspace.ts';
import { nameIn, pluginsOn, tabTypeOf } from '../plugins/registry.ts';
import { wordsFor } from '../studio/studio.ts';
import { categoriesOf, showSide, showSnack, side } from './state.ts';
import { firstNeed, newsOfChats, Teller, type News } from './news.ts';

// A notification of the system when an agent needs the user or is done, while the user looks elsewhere.

export const notices = savedStore('notices', { isOn: true }, (saved) => (isRecord(saved) && typeof saved.isOn === 'boolean' ? { isOn: saved.isOn } : null));

/** Whether the system refused to show the last one. */
export const areRefused = createStore(false);

/** What comes within this time is told together, and what is over by then is not told at all. */
const TOGETHER = 700;

/** A category of a plugin from outside can have news too. */
const isCategory = (name: string) => categoriesOf(engineState()).some(({ id }) => id === name) && !tabTypeOf(name);

function isSeen(opens: Notice['opens']) {
  if (!isFront.get()) return false;
  if ('chatId' in opens) return isInView('chat', opens.chatId);
  if ('settings' in opens) return isInView('settings', opens.settings);
  if ('since' in opens) return isInView('inbox', null);
  const name = nameIn(opens.pluginId, opens.tabId);
  return isCategory(name) ? side.get().isOpen && side.get().category === name : isInView(name, opens.about);
}

/** The last thing that each plugin from outside told, by where it is. */
const ofOutside = createStore<ReadonlyMap<string, News>>(new Map());
let told = 0;

/** What a plugin from outside wants the user to know. Who looks at Puffin gets it in the title bar. */
export function tellOfPlugin(name: string, opens: OpensTab | null, text: string) {
  if (isFront.get() || !opens) return showSnack(`${name}: ${text}`);
  const id = `plugin ${opens.pluginId}.${opens.tabId} ${opens.about}`;
  ofOutside.set((now) => new Map(now).set(id, { id, key: `${++told}`, at: Date.now(), title: name, text, needsYou: false, opens }));
}

export function followNotices() {
  const chatNews = () => newsOfChats(engineState().chats).map((one) => ({ ...one, text: wordsFor(one.id, one.text) }));
  const teller = new Teller(chatNews());
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** The summary that is told or about to be, by its end. */
  let summed: number | null = null;
  let shownSummary: Notice | null = null;

  const newsNow = () => {
    const areOn = pluginsOn();
    return [...chatNews(), ...[...ofOutside.get().values()].filter(({ opens }) => 'pluginId' in opens && areOn.some(({ id }) => id === opens.pluginId))];
  };
  const tell = () => {
    timer = undefined;
    const notice = teller.tell(newsNow(), isSeen);
    if (!notice || !notices.get().isOn) return;
    shownSummary = null; // There is one notification at a time.
    window.puffin.notify(notice);
  };
  /** After sleep the engine tells first that it is time and then what else is new, so this waits for that. */
  const tellSummary = ({ since, until, done }: NonNullable<Summary['due']>) => {
    if (engineState().connection !== 'online') return void (summed = null);
    const words = summaryNotice(inbox.get().count, done);
    if (words && engineState().summary?.isOn && !isFront.get()) {
      teller.forget();
      shownSummary = { ...words, opens: done ? { since, until } : { since: until, until } };
      window.puffin.notify(shownSummary);
    }
    request('seeSummary', { until }).catch(() => (summed = null)); // It is due again with the next connection.
  };
  const follow = () => {
    if (engineState().connection !== 'online') return;
    const due = engineState().summary?.due;
    if (due && due.until !== summed) {
      summed = due.until;
      setTimeout(tellSummary, TOGETHER, due);
    }
    if (shownSummary && isSeen(shownSummary.opens)) {
      shownSummary = null;
      window.puffin.notify(null);
    }
    const now = newsNow();
    if (teller.isOver(now, isSeen)) window.puffin.notify(null);
    if (teller.hasNews(now, isSeen)) timer ??= setTimeout(tell, TOGETHER);
  };

  subscribe(follow);
  ofOutside.subscribe(follow);
  workspace.subscribe(follow);
  notices.subscribe(() => {
    if (!notices.get().isOn && !shownSummary) window.puffin.notify(null);
  });
  document.addEventListener('visibilitychange', () => tellInView(!document.hidden));
  // The engine takes a new connection for a window in view. Saying that would mean that the user did something.
  onBack(() => document.hidden && tellInView(false));
  window.puffin.onSystem((event) => {
    switch (event.type) {
      case 'front':
        if (event.isFront && !isFront.get()) tellInView(true);
        isFront.set(event.isFront);
        return follow();
      case 'awake':
        return wakes.set((now) => now + 1);
      case 'notice-shown':
        return areRefused.set(!event.isShown);
      case 'notice-clicked':
        return goTo(event.opens);
    }
  });
}

/** The engine follows the disk for what is on the screen. */
function tellInView(isInView: boolean) {
  if (engineState().connection === 'online') request('setInView', { isInView }).catch(() => {}); // It looks by itself too.
}

function goTo(opens: Notice['opens']) {
  if ('chatId' in opens) return goToNews(opens.chatId);
  if ('settings' in opens) return void focusInside(openTab('settings', opens.settings).id);
  if ('since' in opens) {
    if (opens.since === opens.until) return openInbox();
    showSide('inbox');
    openStretch(opens);
    return focusCard();
  }
  const name = nameIn(opens.pluginId, opens.tabId);
  if (isCategory(name)) showSide(name);
  else openTab(name, opens.about);
}

/** The question itself when it is still there, or else the chat. */
function goToNews(chatId: string) {
  const chat = engineState().chats.get(chatId);
  if (!chat) return;
  const itemId = firstNeed(chat);
  if (itemId) goToAsk(chatId, itemId);
  else openChat(chatId);
}
