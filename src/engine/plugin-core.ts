import type { CallParams, CallResult, SomeChat } from '../plugin-api/index.ts';
import type { core } from '../plugin-api/index.ts';
import { ProblemError, waitsForUser, withoutKeys, type Chat, type FieldValue, type From, type Manifest, type Place } from '../protocol/index.ts';
import type { Gate } from './plugin-gate.ts';
import type { Store } from './store.ts';

type Core = typeof core;
type Asker = { from: From; manifest: Manifest; gate: Gate };

/** In characters, of all that one plugin keeps. */
const MOST_KEPT = 5_000_000;
const MOST_MESSAGES = 200;
const MOST_NOTICES = 5;
const AN_HOUR = 3_600_000;
/** Changes of chats that come together, in milliseconds. */
const TOGETHER = 100;

/** What Puffin itself does for plugins from outside. The rights were looked at before. */
export class PluginCore {
  /** When each plugin sent its last notifications. */
  private readonly noticed = new Map<string, number[]>();
  private readonly onChats = new Set<() => void>();
  private readonly onFields = new Set<() => void>();
  private telling: NodeJS.Timeout | undefined;

  constructor(
    private readonly store: Store,
    /** The names under which a plugin keeps something. */
    private readonly keyOf: (pluginId: string, key: string) => string,
  ) {}

  /** Something about a chat changed. */
  saw() {
    if (this.onChats.size) this.telling ??= setTimeout(() => {
      this.telling = undefined;
      for (const tell of [...this.onChats]) tell();
    }, TOGETHER);
  }

  /** The user chose something for a plugin in Settings. */
  sawFields() {
    for (const tell of [...this.onFields]) tell();
  }

  settings(now: () => Record<string, FieldValue>, send: (value: { values: Record<string, FieldValue> }) => void): () => void {
    let last = '';
    const tell = () => {
      const values = now();
      if (JSON.stringify(values) === last) return;
      last = JSON.stringify(values);
      send({ values });
    };
    this.onFields.add(tell);
    tell();
    return () => this.onFields.delete(tell);
  }

  call(name: string, given: unknown, asker: Asker): unknown {
    return (this.calls[name as keyof Core['calls']] as (given: unknown, asker: Asker) => unknown)(given, asker);
  }

  chats({ from }: Asker, send: (value: { chats: SomeChat[] }) => void): () => void {
    let last = '';
    const tell = () => {
      const chats = this.store.chats().filter((one) => one.projectId === from.projectId && !one.lead).sort((a, b) => b.updatedAt - a.updatedAt).map((one) => this.shown(one));
      const now = JSON.stringify(chats);
      if (now === last) return;
      last = now;
      send({ chats });
    };
    this.onChats.add(tell);
    tell();
    return () => this.onChats.delete(tell);
  }

  private readonly calls: { [K in keyof Core['calls']]: (given: CallParams<Core, K>, asker: Asker) => CallResult<Core, K> } = {
    about: (_, { from }) => {
      const project = from.projectId === null ? undefined : this.store.project(from.projectId);
      const chat = from.chatId === null ? undefined : this.store.chat(from.chatId);
      const isHere = chat?.projectId === project?.id;
      const places = (project?.repositories ?? []).flatMap(({ repositoryId, access }) => {
        const known = this.store.repository(repositoryId);
        if (!known || known.trustedAt === null) return [];
        const one = (place: Place, mayChange: boolean) => ({ place, name: known.folder.split('/').at(-1)!, mayChange });
        const hasCopy = isHere && chat?.repositories.some((other) => other.repositoryId === repositoryId && other.worktree);
        return [one({ kind: 'own', repositoryId }, access === 'change'), ...(hasCopy ? [one({ kind: 'copy', chatId: chat!.id, repositoryId }, false)] : [])];
      });
      return { project: project ? { id: project.id, name: project.name } : null, chatId: isHere ? (chat?.id ?? null) : null, places, about: null, text: null }; // The app adds the last two.
    },
    kept: ({ key }, { from }) => {
      const text = this.store.setting(this.keyOf(from.pluginId, key));
      return { value: text === null ? null : (JSON.parse(text) as unknown) };
    },
    keep: ({ key, value }, { from }) => {
      const name = this.keyOf(from.pluginId, key);
      if (value === null || value === undefined) {
        this.store.removeSetting(name);
        return {};
      }
      const text = JSON.stringify(value);
      const others = this.store.settings(this.keyOf(from.pluginId, '')).filter((one) => one.name !== name);
      if (others.reduce((sum, one) => sum + one.name.length + one.value.length, name.length + text.length) > MOST_KEPT) throw new ProblemError('invalid', 'A plugin can keep 5 MB at most.', 'Let it throw something away first.');
      this.store.setSetting(name, text);
      return {};
    },
    messages: ({ chatId }, asker) => {
      this.chatOf(chatId, asker);
      const texts = this.store.items(chatId).flatMap((item) => (item.kind === 'text' ? [{ from: item.from, text: withoutKeys(item.text), at: item.createdAt }] : []));
      return { messages: texts.slice(-MOST_MESSAGES) };
    },
    // The app does these three, once they are allowed here.
    copy: () => ({}),
    draft: ({ chatId }, asker) => {
      if (chatId !== null) this.chatOf(chatId, asker);
      return {};
    },
    notify: (_, { from, manifest }) => {
      const since = Date.now() - AN_HOUR;
      const last = (this.noticed.get(from.pluginId) ?? []).filter((at) => at > since);
      if (last.length >= MOST_NOTICES) throw new ProblemError('busy', `${manifest.name} sent ${MOST_NOTICES} notifications in the last hour, and that is the most.`);
      this.noticed.set(from.pluginId, [...last, Date.now()]);
      return {};
    },
  };

  private chatOf(chatId: string, { gate, manifest }: Asker): Chat {
    const chat = gate.chat(chatId);
    if (!chat) throw new ProblemError('no-access', `${manifest.name} is not open in the project of this chat.`, 'Open it there.');
    return chat;
  }

  private shown({ id, title, updatedAt }: Chat): SomeChat {
    const turn = this.store.lastTurn(id);
    const needsUser = turn?.state === 'working' && this.store.itemsOfTurn(turn.id).some(waitsForUser);
    return { id, title, updatedAt, state: needsUser ? 'needs-you' : (turn?.state ?? 'new') };
  }
}
