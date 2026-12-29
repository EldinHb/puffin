import { randomUUID } from 'node:crypto';
import type { CallParams, CallResult, SomeChat } from '../plugin-api/index.ts';
import type { core } from '../plugin-api/index.ts';
import { onlyAsks, PRODUCT, ProblemError, sendsAsUser, visible, waitsForUser, withoutKeys, type Chat, type FieldValue, type From, type Manifest, type Place } from '../protocol/index.ts';
import type { PluginAccounts } from './plugin-accounts.ts';
import type { PanelAsker } from './plugin-asks.ts';
import type { PluginChoices } from './plugin-choices.ts';
import type { Bounds, Sender } from './plugin-code.ts';
import type { PluginKeys } from './plugin-keys.ts';
import { askSite, type SentKey } from './plugin-net.ts';
import type { Gate } from './plugin-gate.ts';
import type { Store } from './store.ts';

type Core = typeof core;
type Asker = { from: From; manifest: Manifest; gate: Gate; /** Its code without a screen, and not a panel in which the user is. */ isCode: boolean; bounds: Bounds; sender: Sender | null; /** Null for its code. */ panel: PanelOf | null; stopped: AbortSignal };
/** The panel that asks, as the app says it. */
export interface PanelOf {
  id: string;
  /** Calls it when the connection of the app is lost. Returns what takes that away. */
  onLost(end: () => void): () => void;
}
type Given<K extends keyof Core['calls']> = CallParams<Core, K>;

/** What the rest of the engine does for it. */
export interface CoreAround {
  run(plugin: string, chatId: string, repositoryId: string | null, command: string, stopped: AbortSignal): Promise<{ hasWorked: boolean; output: string }>;
  show(from: From, given: Given<'show'>): void;
  /** Those that the user gave for plugins. */
  keys: PluginKeys;
  accounts: PluginAccounts;
  choices: PluginChoices;
  ask(given: Given<'ask'>, asker: PanelAsker): Promise<{ text: string }>;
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
    ask: (given, asker) => {
      this.isWithUser(asker);
      const { from, manifest, sender, panel, stopped } = asker;
      return this.around.ask(given, { from, manifest, panelId: panel?.id ?? null, byUser: sender?.by === 'user', stopped, onLost: (end) => panel?.onLost(end) ?? (() => {}) });
    },
    notify: ({ text }, { from, manifest, isCode }) => {
      const since = Date.now() - AN_HOUR;
      const last = (this.noticed.get(from.pluginId) ?? []).filter((at) => at > since);
      if (last.length >= MOST_NOTICES) throw new ProblemError('busy', `${manifest.name} sent ${MOST_NOTICES} notifications in the last hour, and that is the most.`);
      this.noticed.set(from.pluginId, [...last, Date.now()]);
      if (isCode) this.around.notice(from.pluginId, visible(text));
      return {};
    },
    fetch: async (given, asker) => {
      const { from: { pluginId }, manifest } = asker;
      this.mayFetch(given, asker);
      const now = this.fetching.get(pluginId) ?? 0;
      if (now >= MOST_FETCHES) throw new ProblemError('busy', `${manifest.name} can ask ${MOST_FETCHES} things of sites at once.`, 'Its author has to repair this.');
      this.fetching.set(pluginId, now + 1);
      try {
        return await this.fetch(given, asker);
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

  /** What a request in the name of the user needs, and what a tool that only fetches is held to. */
  private mayFetch({ method, key, account, headers, body }: Given<'fetch'>, { manifest, bounds, sender }: Asker) {
    const wrong = (message: string) => new ProblemError('no-access', message, 'Its author has to repair this.');
    if (key !== null && account !== null) throw wrong('A request goes with a key or with an account, and not with both.');
    // Asking once per chat for such a tool rests on four things together: only GET and HEAD, only this one account or key, no other
    // way out, and nothing handed on. The first two are here. The third is in `callFor`, which refuses all but `fetch`, and the last
    // is in `PluginCodes.do`: each call has a process of its own that ends with the answer. Without one of them it can send, and has to ask each time.
    if (bounds !== null && bounds !== 'reads') {
      if ((account ?? key) !== bounds.fetches) throw wrong(`This tool only fetches with “${visible(bounds.fetches)}”, as plugin.json says.`);
      if (!onlyAsks(method) || body !== null) throw wrong('A tool that only fetches can only use GET and HEAD, and send nothing along.');
      const other = Object.keys(headers).find((name) => !/^(accept|accept-language|if-[a-z-]+)$/i.test(name));
      if (other !== undefined) throw wrong(`A tool that only fetches cannot send the header “${visible(other).slice(0, 60)}”.`);
    }
    if (sendsAsUser({ method, key, account }) && !sender) throw new ProblemError('no-access', `${PRODUCT} only sends something with your ${account === null ? 'key' : 'account'} after you did something.`, `Click in ${manifest.name} and try it again.`);
  }

  private async fetch(given: Given<'fetch'>, { from, manifest, gate, sender, stopped }: Asker): Promise<CallResult<Core, 'fetch'>> {
    const { pluginId } = from;
    const { keys, accounts, choices } = this.around;
    const sites = gate.which('network');
    const sends = sendsAsUser(given);
    let isOut = false;
    const ask = (sent: SentKey | null) => askSite(given, sites, manifest.name, stopped, { sent, all: [...keys.of(pluginId), ...accounts.of(pluginId)], onOut: () => (isOut = true) });
    const done = (isKnown: boolean) => sends && this.sent(given, from, manifest, sender!, isKnown);
    const { key, account: id } = given;
    try {
      let answer: CallResult<Core, 'fetch'>;
      if (id !== null) {
        const account = manifest.accounts.find((one) => one.id === id);
        const chosen = account ? choices.chosen(pluginId, account) : null;
        const token = () => accounts.toSend(pluginId, manifest, id, given.url, chosen, stopped);
        const sent = await token();
        answer = await ask(sent);
        // The service did nothing with it, so it can go once more.
        if (answer.status === 401 && (await accounts.refused({ pluginId, accountId: id }, sent.value, manifest, chosen))) answer = await ask(await token());
      } else {
        const sent = key === null ? null : await keys.toSend(pluginId, manifest, key, stopped);
        answer = await ask(sent);
        if (key !== null) keys.used(pluginId, key, sent!.value, answer.status);
      }
      if (answer.status < 400 || answer.status >= 500) done(answer.status < 400);
      return answer;
    } catch (error) {
      if (isOut) done(false); // It can have arrived.
      throw error;
    }
  }

  /** For the record of what was done. Only the site, because the rest of an address can hold anything. */
  private sent({ method, url, key, account: id }: Given<'fetch'>, { projectId }: From, { name, keys, accounts }: Manifest, { by, why, chatId }: Sender, isKnown: boolean) {
    const account = accounts.find((one) => one.id === id);
    const host = account ? new URL(url).hostname : keys.find((one) => one.id === key)!.host;
    this.store.did({
      id: `send:${randomUUID()}`, what: 'send', by, projectId, chatId, about: `${name}: ${method} to ${host}`,
      facts: [why, account ? `It went with your account ${account.name}.` : `It went with your key for ${host}.`, isKnown ? `${host} took it.` : `${PRODUCT} does not know whether ${host} took it.`],
    });
  }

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
