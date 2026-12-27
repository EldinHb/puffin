import { chatStatus, needsOf, type ChatState, type ClientState, type Notice } from '../../protocol/index.ts';
import { lastWork } from '../chat/runs.ts';

// Decides what a notification of the system says, and when it is over. It knows nothing of the system.

/** What there is to tell about a chat, or about a tab of a plugin that the user added. The same `key` is told once. */
export interface News {
  /** What it is about. There is one news about it at a time. */
  id: string;
  key: string;
  at: number;
  title: string;
  /** Only the status, because a question or a command can hold anything. */
  text: string;
  needsYou: boolean;
  opens: Notice['opens'];
}

/** What the user wrote in, so they are in the middle of it. Everything that goes on without them is in the Inbox only. */
const isOfUser = (chat: ChatState) => !chat.chat.byItself && !(chat.chat.schedule && lastWork(chat)[0]?.number === 1);

function newsOf(chat: ChatState): News | null {
  const turn = chat.turns.at(-1);
  const { state, text } = chatStatus(chat);
  if (!turn || !['needs-you', 'done', 'failed'].includes(state) || !isOfUser(chat)) return null;
  const { id, title } = chat.chat;
  const needs = state === 'needs-you' ? needsOf(chat) : [];
  const item = needs.find(({ chatId }) => chatId === id);
  if (needs.length && !item) return null; // Only a worker of its team asks.
  const key = item?.id ?? (state === 'needs-you' ? `${turn.id} ${text}` : turn.id);
  return { id, key, at: item?.createdAt ?? turn.endedAt ?? turn.startedAt, title, text, needsYou: state === 'needs-you', opens: { chatId: id } };
}

export const newsOfChats = (chats: ClientState['chats']): News[] => [...chats.values()].flatMap((chat) => newsOf(chat) ?? []);

/** What the chat waits for, when it does. */
export const firstNeed = (chat: ChatState) => needsOf(chat)[0]?.id;

type IsSeen = (opens: Notice['opens']) => boolean;

/** Remembers what was told, and says what the notification has to be now. It gets all that holds now each time. */
export class Teller {
  /** What the user knows about each thing, by its key. */
  private known = new Map<string, string>();
  private shown: News[] = [];

  /** What is there already at the start is no news. */
  constructor(now: News[]) {
    this.knows(now);
  }

  knows(now: News[]) {
    for (const { id, key } of now) this.known.set(id, key);
  }

  /** Whether something new is waiting to be told. */
  hasNews(now: News[], isSeen: IsSeen): boolean {
    let hasNews = false;
    for (const news of now) {
      if (this.known.get(news.id) === news.key) continue;
      if (isSeen(news.opens)) this.knows([news]);
      else hasNews = true;
    }
    return hasNews;
  }

  /** The notification with everything new in it, and with what the one before said when that still holds. */
  tell(now: News[], isSeen: IsSeen): Notice | null {
    if (!this.hasNews(now, isSeen)) return null;
    const all = now.filter(({ id, key, opens }) => !isSeen(opens) && (this.known.get(id) !== key || this.isShown(id, key)));
    this.knows(all);
    this.shown = all.sort((a, b) => a.at - b.at);
    return noticeOf(this.shown);
  }

  private isShown = (id: string, key: string) => this.shown.some((one) => one.id === id && one.key === key);

  /** Another notification took its place. */
  forget() {
    this.shown = [];
  }

  /**
   * Whether the notification is over: one of its chats was opened, or nothing in it holds any more.
   * With several, the rest is in the Inbox.
   */
  isOver(now: News[], isSeen: IsSeen): boolean {
    if (!this.shown.length) return false;
    if (now.some(({ id, key }) => this.isShown(id, key)) && !this.shown.some(({ opens }) => isSeen(opens))) return false;
    this.shown = [];
    return true;
  }
}

const LONGEST = 80;
const MOST = 3;
const short = (title: string) => (title.length > LONGEST ? `${title.slice(0, LONGEST - 1).trimEnd()}…` : title);

function noticeOf(all: News[]): Notice {
  const [first] = all as [News];
  if (all.length === 1) return { title: short(first.title), text: first.text, opens: first.opens };
  const lines = all.slice(0, MOST).map(({ title, text }) => `${short(title)}: ${text}`);
  if (all.length > MOST) lines.push(`and ${all.length - MOST} more`);
  const areChats = all.every(({ opens }) => 'chatId' in opens);
  const needed = areChats ? `${all.length} chats need you` : `${all.length} things need you`;
  const other = areChats ? `News in ${all.length} chats` : `News about ${all.length} things`;
  return { title: all.every((one) => one.needsYou) ? needed : other, text: lines.join('\n'), opens: (all.find((one) => one.needsYou) ?? first).opens };
}
