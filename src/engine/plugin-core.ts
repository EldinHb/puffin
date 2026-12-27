import type { CallParams, CallResult, SomeChat } from '../plugin-api/index.ts';
import type { core } from '../plugin-api/index.ts';
import { ProblemError, visible, waitsForUser, withoutKeys, type Chat, type FieldValue, type From, type Manifest, type Place } from '../protocol/index.ts';
import type { PluginKeys } from './plugin-keys.ts';
import { askSite } from './plugin-net.ts';
import type { Gate } from './plugin-gate.ts';
import type { Store } from './store.ts';

type Core = typeof core;
type Asker = { from: From; manifest: Manifest; gate: Gate; /** Its code without a screen, and not a panel in which the user is. */ isCode: boolean; stopped: AbortSignal };
type Given<K extends keyof Core['calls']> = CallParams<Core, K>;

/** What the rest of the engine does for it. */
export interface CoreAround {
  run(plugin: string, chatId: string, repositoryId: string | null, command: string, stopped: AbortSignal): Promise<{ hasWorked: boolean; output: string }>;
  show(from: From, given: Given<'show'>): void;
  /** Those that the user gave for plugins. */
  keys: PluginKeys;
  /** For its code. That of a panel, the app says. */
  notice(pluginId: string, text: string): void;
}

/** In characters, of all that one plugin keeps. */
const MOST_KEPT = 5_000_000;
const MOST_MESSAGES = 200;
const MOST_NOTICES = 5;
/** In characters, of a badge. */
const MOST_BADGE = 4;
/** To sites, of one plugin at once. */
const MOST_FETCHES = 6;
/** For a command, in milliseconds. */
const LONGEST_RUN = 10 * 60_000;
const AN_HOUR = 3_600_000;
/** Changes of chats that come together, in milliseconds. */
const TOGETHER = 100;

/** What Puffin itself does for plugins from outside. The rights were looked at before. */
export class PluginCore {
  /** When each plugin sent its last notifications. */
  private readonly noticed = new Map<string, number[]>();
  private readonly onChats = new Set<() => void>();
  private readonly onFields = new Set<() => void>();
  /** How much each plugin has under way. */
  private readonly fetching = new Map<string, number>();
  private readonly running = new Set<string>();
  private telling: NodeJS.Timeout | undefined;

  constructor(
    private readonly store: Store,
    /** The names under which a plugin keeps something. */
    private readonly keyOf: (pluginId: string, key: string) => string,
    private readonly around: CoreAround,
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

  private readonly calls: { [K in keyof Core['calls']]: (given: CallParams<Core, K>, asker: Asker) => CallResult<Core, K> | Promise<CallResult<Core, K>> } = {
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
    // The app does these three for a panel, once they are allowed here.
    copy: (_, asker) => (this.isWithUser(asker), {}),
    draft: ({ chatId }, asker) => {
      this.isWithUser(asker);
      if (chatId !== null) this.chatOf(chatId, asker);
      return {};
    },
    notify: ({ text }, { from, manifest, isCode }) => {
      const since = Date.now() - AN_HOUR;
      const last = (this.noticed.get(from.pluginId) ?? []).filter((at) => at > since);
      if (last.length >= MOST_NOTICES) throw new ProblemError('busy', `${manifest.name} sent ${MOST_NOTICES} notifications in the last hour, and that is the most.`);
      this.noticed.set(from.pluginId, [...last, Date.now()]);
      if (isCode) this.around.notice(from.pluginId, visible(text));
      return {};
    },
    fetch: async (given, { from: { pluginId }, manifest, gate, stopped }) => {
      const now = this.fetching.get(pluginId) ?? 0;
      if (now >= MOST_FETCHES) throw new ProblemError('busy', `${manifest.name} can ask ${MOST_FETCHES} things of sites at once.`, 'Its author has to repair this.');
      this.fetching.set(pluginId, now + 1);
      try {
        const { keys } = this.around;
        const sites = gate.which('network');
        const sent = given.key === null ? null : await keys.toSend(pluginId, manifest, given.key, stopped);
        const answer = await askSite(given, sites, manifest.name, stopped, { sent, all: keys.of(pluginId) });
        if (given.key !== null) keys.used(pluginId, given.key, sent!.value, answer.status);
        return answer;
      } finally {
        this.fetching.set(pluginId, this.fetching.get(pluginId)! - 1);
      }
    },
    run: async ({ command, chatId, repositoryId }, asker) => {
      const { from: { pluginId }, manifest, gate, stopped } = asker;
      if (!gate.which('commands').has(command)) throw new ProblemError('no-access', `${manifest.name} did not ask for this command.`, 'Its author can ask for it in plugin.json, exactly as it is run, and then you decide.');
      this.chatOf(chatId, asker);
      if (this.running.has(pluginId)) throw new ProblemError('busy', `${manifest.name} is running a command already.`);
      this.running.add(pluginId);
      try {
        return await this.around.run(manifest.name, chatId, repositoryId, command, AbortSignal.any([stopped, AbortSignal.timeout(LONGEST_RUN)]));
      } finally {
        this.running.delete(pluginId);
      }
    },
    show: ({ slot, chatId, value }, asker) => {
      const { from, manifest, isCode } = asker;
      const known = manifest.slots.find(({ id }) => id === slot);
      const wrong = (message: string) => new ProblemError('invalid', message, 'Its author has to repair this.');
      if (!isCode) throw wrong('Only the code of a plugin can show something in a slot.');
      if (!known) throw wrong(`${manifest.name} has no slot “${visible(slot).slice(0, 40)}”.`);
      if (known.where === 'category' && chatId !== null) throw wrong('A badge is about the project and not about one chat.');
      if (known.where === 'result' && chatId === null) throw wrong('A line on a result has to say of which chat.');
      if (chatId !== null) this.chatOf(chatId, asker);
      if (value && known.where === 'category' && [...value.text].length > MOST_BADGE) throw wrong(`A badge has room for ${MOST_BADGE} characters.`);
      if (value && (visible(value.text) !== value.text || /[\n\t]/.test(value.text))) throw wrong('A line in a slot is one line, without characters that cannot be seen.');
      this.around.show(from, { slot, chatId, value });
      return {};
    },
  };

  private isWithUser({ manifest, isCode }: Asker) {
    if (isCode) throw new ProblemError('no-access', `Only a panel of ${manifest.name} can do this, while the user is in it.`, 'Its author has to repair this.');
  }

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
