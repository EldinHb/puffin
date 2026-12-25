import { chatStatus, needsYou, type ChatState, type ClientState, type Notice } from '../../protocol/index.ts';

// Decides what a notification of the system says, and when it is over. It knows nothing of the system.

/** What there is to tell about a chat. The same `key` is told once. */
interface News {
  chatId: string;
  key: string;
  at: number;
  title: string;
  /** Only the status, because a question or a command can hold anything. */
  text: string;
  needsYou: boolean;
}

function newsOf(chat: ChatState): News | null {
  const turn = chat.turns.at(-1);
  const { state, text } = chatStatus(chat);
  if (!turn || !['needs-you', 'done', 'failed'].includes(state)) return null;
  const item = state === 'needs-you' ? needOf(chat) : undefined;
  return { chatId: chat.chat.id, key: item?.id ?? (state === 'needs-you' ? `${turn.id} ${text}` : turn.id), at: item?.createdAt ?? turn.endedAt ?? turn.startedAt, title: chat.chat.title, text, needsYou: state === 'needs-you' };
}

const needOf = (chat: ChatState) => needsYou({ chats: new Map([[chat.chat.id, chat]]) })[0]?.item;

/** What the chat waits for, when it does. */
export const firstNeed = (chat: ChatState) => needOf(chat)?.id;

/** Remembers what was told, and says what the notification has to be now. */
export class Teller {
  /** What the user knows about each chat, by its key. */
  private known = new Map<string, string>();
  private shown: News[] = [];

  /** What is there already at the start is no news. */
  constructor(chats: ClientState['chats']) {
    for (const [id, chat] of chats) this.known.set(id, newsOf(chat)?.key ?? '');
  }

  /** Whether something new is waiting to be told. */
  hasNews(chats: ClientState['chats'], isSeen: (chatId: string) => boolean): boolean {
    let hasNews = false;
    for (const [id, chat] of chats) {
      const key = newsOf(chat)?.key;
      if (key === undefined || this.known.get(id) === key) continue;
      if (isSeen(id)) this.known.set(id, key);
      else hasNews = true;
    }
    return hasNews;
  }

  /** The notification with everything new in it, and with what the one before said when that still holds. */
  tell(chats: ClientState['chats'], isSeen: (chatId: string) => boolean): Notice | null {
    if (!this.hasNews(chats, isSeen)) return null;
    const all: News[] = [];
    for (const [id, chat] of chats) {
      const news = newsOf(chat);
      if (!news || isSeen(id)) continue;
      const wasShown = this.shown.some(({ key }) => key === news.key);
      if (this.known.get(id) === news.key && !wasShown) continue;
      this.known.set(id, news.key);
      all.push(news);
    }
    this.shown = all.sort((a, b) => a.at - b.at);
    return noticeOf(this.shown);
  }

  /**
   * Whether the notification is over: one of its chats was opened, or nothing in it holds any more.
   * With several, the rest is in Needs you, which the user has in view by then.
   */
  isOver(chats: ClientState['chats'], isSeen: (chatId: string) => boolean): boolean {
    if (!this.shown.length) return false;
    const holds = ({ chatId, key }: News) => {
      const chat = chats.get(chatId);
      return chat !== undefined && newsOf(chat)?.key === key;
    };
    if (this.shown.some(holds) && !this.shown.some(({ chatId }) => isSeen(chatId))) return false;
    this.shown = [];
    return true;
  }
}

const LONGEST = 80;
const MOST = 3;
const short = (title: string) => (title.length > LONGEST ? `${title.slice(0, LONGEST - 1).trimEnd()}…` : title);

function noticeOf(all: News[]): Notice {
  const [first] = all as [News];
  if (all.length === 1) return { title: short(first.title), text: first.text, chatId: first.chatId };
  const lines = all.slice(0, MOST).map(({ title, text }) => `${short(title)}: ${text}`);
  if (all.length > MOST) lines.push(`and ${all.length - MOST} more`);
  return { title: all.every((one) => one.needsYou) ? `${all.length} chats need you` : `News in ${all.length} chats`, text: lines.join('\n'), chatId: (all.find((one) => one.needsYou) ?? first).chatId };
}
