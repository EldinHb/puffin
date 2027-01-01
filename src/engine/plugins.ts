import { randomUUID as newId } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { core, type AgentTool, type Contract, type EngineHalf, type EnginePlugin, type Host, type ToolTurn, type TopicValue } from '../plugin-api/index.ts';
import { ports, processes, shell } from '../platform/index.ts';
import { CORE, fieldValues, fitsField, onlyReadsWith, ProblemError, sourcesOf, type Account, type Change, type FieldValue, type From, type GivenAccount, type Item, type Manifest, type Outside, type Place, type Plugin, type PluginAsk, type Source, type ToolChoice, type Turn } from '../protocol/index.ts';
import { git, gitFoldersOf, repositoryOf, withOwnSettings } from './git.ts';
import { isWithin, keptInGit, keptPlaceOf, moveAside } from './kept.ts';
import { logFault } from './log.ts';
import type { AgentAdapter } from './agents/agent.ts';
import { PluginTools } from './plugin-agents.ts';
import type { Chats } from './chats.ts';
import type { Moves } from './moves.ts';
import { boundsOf, PluginCodes, type Bounds, type Sender } from './plugin-code.ts';
import { PluginAsks } from './plugin-asks.ts';
import { PluginCore, type PanelOf } from './plugin-core.ts';
import { bindingOf as accountFor, type PluginAccounts } from './plugin-accounts.ts';
import { PluginChoices } from './plugin-choices.ts';
import { bindingOf, PluginKeys } from './plugin-keys.ts';
import { Gate } from './plugin-gate.ts';
import { isInside, realPath } from './paths.ts';
import type { PullSeen } from './branch-records.ts';
import type { PullOf, PullsOf } from './copies.ts';
import { fetchTip, pushCommit, tipOf } from './push.ts';
import { shellEnv } from './shell-env.ts';
import { isSafeguardOn } from './safeguards.ts';
import { tookBackKey, type Store } from './store.ts';

/** What one connection follows, by the id that the window gave it. Each ends once. */
export type Watches = Map<string, () => void>;

/** The setting that holds the ids of the plugins that are off. */
const OFF = 'plugins-off';
/** And the one with why Puffin itself turned a version off, by plugin. */
const STOPPED = 'plugins-stopped';
/** Under which name what the user chose for a plugin is. A plugin cannot write there itself. */
const FIELDS = '!settings';
/** So many times within this time, in milliseconds, and Puffin turns it off. */
const MOST_FAILURES = 3;
const FAILURES_WITHIN = 10 * 60_000;

/** What a tool that only reads can ask of Puffin itself. Whoever adds a call has to think of it here. */
const SEALED_CALLS = new Set(['about', 'kept', 'messages']);

/** Who asks something for a plugin. A panel has none of the first two, and only a panel has the last one. */
interface As {
  isCode?: boolean;
  bounds?: Bounds;
  sender?: Sender | null;
  panel?: PanelOf | null;
}

/** What comes within this time counts as one, in milliseconds. */
const TOGETHER = 50;

/** Turns plugins on and off, checks what goes in and out, and passes it on. Knows nothing of any single one. */
export class Plugins {
  private readonly halves = new Map<string, EngineHalf<Contract>>();
  /** What is followed of a plugin, to end it when that is turned off. */
  private readonly followed = new Map<string, Set<() => void>>();
  /** Who waits for the end of a turn, by chat. */
  private readonly waiting = new Map<string, { messageId: string | undefined; go: (turn: Turn) => void }[]>();
  private readonly stops = new Map<string, AbortController>();
  private readonly told = new Map<string, string>();
  private readonly plugins: EnginePlugin[];
  /** What is known of those from outside, by id. */
  private readonly outside = new Map<string, Outside>();
  private readonly core: PluginCore;
  private readonly choices: PluginChoices;
  /** What its panels ask an agent. */
  readonly asks: PluginAsks;
  private readonly codes: PluginCodes;
  private readonly agentTools: PluginTools;
  /** Puffin was opened without those from outside. */
  private areOut = false;
  /** Gives the files of one from outside, checked again. */
  private readonly files = new Map<string, () => Promise<Map<string, Buffer>>>();
  /** What a plugin from outside wrote last, by plugin and file, so that only what somebody else wrote is kept. */
  private readonly written = new Map<string, string>();
  /** When something of a plugin ended that should not. */
  private readonly failures = new Map<string, number[]>();
  private readonly onActed = new Set<() => void>();
  private readonly onUser = new Set<() => void>();
  private readonly onSignedIn = new Set<(agentId: string) => void>();
  private acting: NodeJS.Timeout | undefined;
  /** The windows that follow something. */
  private readonly windows = new Set<Watches>();
  /** Those of all windows that are hidden. A window says so when it connects, before it follows something. */
  private readonly hidden = new WeakSet<Watches>();

  constructor(
    private readonly store: Store,
    private readonly chats: Chats,
    private readonly moves: Moves,
    builtIn: EnginePlugin[],
    /** Where files stay that a plugin took away. */
    private readonly kept: string,
    /** Those that the user gave for plugins. */
    private readonly keys: PluginKeys,
    /** Those that the user signed in to for them. */
    private readonly accounts: PluginAccounts,
    adapters: AgentAdapter[],
    tellAsks: (asks: PluginAsk[]) => void,
  ) {
    this.plugins = [...builtIn];
    this.choices = new PluginChoices(store);
    keys.onUsed = (id) => this.tell(this.find(id));
    accounts.onChange = (id) => {
      const one = this.plugins.find(({ manifest }) => manifest.id === id); // It can be gone by now.
      if (one) this.tell(one);
    };
    this.asks = new PluginAsks(store, {
      adapters,
      agents: () => chats.agentList(),
      usual: () => chats.usual(),
      fullNow: (agentId, modelId) => chats.fullNow(agentId, modelId),
      asksFirst: this.choices.asksFirst,
      tell: tellAsks,
      changed: (id) => this.halves.has(id) && this.tell(this.find(id)),
    });
    this.core = new PluginCore(store, ownKey, {
      ask: (given, asker) => this.asks.ask(given, asker),
      run: (plugin, chatId, repositoryId, command, stopped) => this.chats.runIn(plugin, chatId, repositoryId, command, stopped),
      show: (from, given) => this.codes.show(from, given),
      keys,
      accounts,
      choices: this.choices,
      notice: (pluginId, text) => this.store.announce({ type: 'plugin-notice', pluginId, text }),
    });
    this.codes = new PluginCodes(store, {
      plugins: () => this.outsideOn(),
      files: (id) => this.files.get(id)!(),
      call: (from, id, name, params, bounds, sender) => this.callFor(from, id, name, params, { isCode: true, bounds, sender }),
      watch: (from, watches, watchId, what, send, ended) => this.watchFor(from, watches, watchId, what, send, ended),
      failed: (id, hash, message) => this.failed(id, hash, message),
      changed: (id) => this.halves.has(id) && this.tell(this.find(id)),
    });
    this.agentTools = new PluginTools({
      plugins: () => this.outsideOn(),
      chat: (id) => store.chat(id),
      isTeamBroken: (itemId) => store.brokenTeam(itemId) !== null,
      choice: (id, tool) => this.choices.tool(id, tool),
      asksAboutTools: () => isSafeguardOn(store, 'tools'),
      dontAsk: (id, { name }) => this.setTool(id, name, 'never'),
      canSend: ({ id, accounts: all }) => all.some((account) => !onlyReadsWith(account, accounts.stateOf({ pluginId: id, accountId: account.id }).more)),
      do: ({ manifest: { id }, hash }, projectId, tool, given, sender) => {
        const from: From = { pluginId: id, hash, projectId, chatId: null };
        this.askerOf(from); // The turn can be older than what the user chose since.
        return this.codes.do(from, tool.name, given, boundsOf(tool), sender);
      },
    });
  }

  start() {
    for (const one of this.plugins) if (!this.off().includes(one.manifest.id)) this.turnOn(one);
  }

  /** One of them is on or off, or another version. */
  onChange: () => void = () => {};

  /** Those from outside that are on. */
  outsideOn() {
    return this.plugins.flatMap(({ manifest }) => (this.outside.has(manifest.id) && this.halves.has(manifest.id) ? [{ manifest, hash: this.outside.get(manifest.id)!.hash }] : []));
  }

  /** None from outside runs, or those that are on do again. */
  async leaveOut(areOut: boolean) {
    if (this.areOut === areOut) return;
    this.areOut = areOut;
    for (const one of [...this.plugins]) {
      if (this.areOut !== areOut) return; // The other one was said meanwhile, and does the rest.
      const { id } = one.manifest;
      const outside = this.outside.get(id);
      if (!outside) continue;
      if (areOut) await this.turnOff(id);
      else if (!this.halves.has(id) && !outside.problem && !outside.removed && !this.off().includes(id)) this.turnOn(one);
      this.tell(one);
    }
  }

  isOn = (id: string) => this.halves.has(id);

  list(): Plugin[] {
    return this.plugins.map((one) => this.shown(one));
  }

  /** Something of them runs that the user would miss. */
  isRunning(): boolean {
    return this.list().some(({ running }) => running.length > 0);
  }

  /** Every change of the engine. */
  saw(change: Change) {
    if (['chat', 'turn', 'item'].includes(change.type)) this.core.saw();
    if (change.type === 'turn' || (change.type === 'item' && change.item.kind === 'step' && change.item.state !== 'working')) this.acted();
    if (change.type !== 'turn' && change.type !== 'chat') return;
    const chat = change.type === 'chat' ? change.chat : this.store.chat(change.turn.chatId);
    const chatId = chat?.lead?.chatId ?? chat?.id;
    const waiting = chatId !== undefined && this.waiting.get(chatId);
    if (!waiting || this.isAtWork(chatId)) return;
    // A message that waits, such as at a limit, gets a turn of its own later.
    const isLater = ({ messageId }: { messageId: string | undefined }) => this.isWaiting(chatId, messageId);
    const later = waiting.filter(isLater);
    if (later.length === waiting.length) return;
    if (later.length) this.waiting.set(chatId, later);
    else this.waiting.delete(chatId);
    const turn = this.store.lastTurn(chatId)!;
    for (const one of waiting) if (!later.includes(one)) one.go(turn);
  }

  private isWaiting = (chatId: string, messageId: string | undefined) => messageId !== undefined && !!this.store.chat(chatId)?.waiting.some(({ id }) => id === messageId);

  /** The chat, or the team that it leads. When a team stops, its workers still need a moment. */
  private isAtWork(chatId: string): boolean {
    const isAtTurn = (id: string) => this.store.lastTurn(id)?.state === 'working';
    return isAtTurn(chatId) || this.store.chat(chatId)?.team?.state === 'working' || this.store.workers(chatId).some(({ id }) => isAtTurn(id));
  }

  /** Files can be different now, or the user comes back to the window. The system does not always say so. */
  readonly acted = () => {
    if (this.onActed.size) this.acting ??= setTimeout(() => {
      this.acting = undefined;
      for (const tell of [...this.onActed]) tell();
    }, TOGETHER);
  };

  /** A window is hidden, or it is there again. That is said too each time the user comes back to it. */
  setInView(watches: Watches, isInView: boolean) {
    if (!isInView) return void this.hidden.add(watches);
    this.hidden.delete(watches);
    this.acted();
    this.userActed();
  }

  readonly signedIn = (agentId: string) => {
    for (const tell of [...this.onSignedIn]) tell(agentId);
  };

  /** The user is here, and did something. */
  userActed() {
    for (const tell of [...this.onUser]) tell();
  }

  private isInView(): boolean {
    for (const watches of this.windows) if (!watches.size) this.windows.delete(watches); // It is closed, or follows nothing.
    return [...this.windows].some((watches) => !this.hidden.has(watches));
  }

  /** What stands behind something that a chat is about. */
  read(sources: Source[], room?: number): Promise<{ text: string; isCut: boolean }[]> {
    const half = [...this.halves.values()].find((one) => 'read' in one);
    if (!half) throw new ProblemError('plugin-off', 'Git is turned off, so Puffin cannot read this.', 'Turn it on in Settings, or paste the text yourself.');
    return half.read!(sources, room);
  }

  /** The pull request that belongs to this branch now, from the plugin that knows it. */
  pullOf: PullOf = (...about) => [...this.halves.values()].find((one) => 'pullOf' in one)?.pullOf?.(...about) ?? Promise.resolve(null);

  /** The pull requests of many branches, from the same plugin. Undefined when it is off, so that nobody can say. */
  pullsOf: PullsOf = (...about) => [...this.halves.values()].find((one) => 'pullsOf' in one)?.pullsOf?.(...about) ?? Promise.resolve(undefined);

  /** What a plugin saw of the pull requests of a repository, while it asked for its own list. */
  onPulls: (repositoryId: string, pulls: PullSeen[]) => void = () => {};

  /** Not of a plugin: the engine itself wants to hear when something can be different. */
  whenActed(tell: () => void) {
    this.onActed.add(tell);
  }

  inProject = (projectId: string) => [...this.halves.values()].flatMap((half) => half.inProject?.(projectId) ?? []);

  withOther = (chatId: string, to: { agentId: string; modelId: string; effortId: string | null }) => [...this.halves.values()].some((half) => half.withOther?.(chatId, to) ?? false);

  onProject(projectId: string, change: 'removed' | 'restored') {
    for (const half of this.halves.values()) half.onProject?.(projectId, change);
  }

  /** What the agent of this chat gets from all of them. */
  tools(chatId: string, turn: ToolTurn): AgentTool[] {
    return [...[...this.halves].flatMap(([id, half]) => (half.tools?.(chatId, turn) ?? []).filter(({ name }) => name.startsWith('propose_') || (id === 'browser' && name.startsWith('browser_')))), ...this.agentTools.toolsFor(chatId, turn)];
  }

  async set(id: string, isOn: boolean) {
    const one = this.find(id);
    const { problem, removed } = this.outside.get(id) ?? {};
    if (isOn && removed) throw new ProblemError('plugin-off', 'You removed this plugin.', 'Bring it back first.');
    if (isOn && problem) throw new ProblemError(problem.code, problem.message, problem.fix);
    const off = this.off().filter((other) => other !== id);
    this.store.write(() => {
      this.store.setSetting(OFF, JSON.stringify(isOn ? off : [...off, id]));
      this.setStopped(id, null);
    });
    this.failures.delete(id);
    if (isOn && !this.halves.has(id)) this.turnOn(one);
    if (!isOn) await this.turnOff(id);
    this.tell(one);
  }

  // ---- From outside ----

  readonly problemOf = (id: string) => this.outside.get(id)?.problem ?? null;

  /** Something of this version ended that should not. One that goes on like this is turned off, until the user turns it on. */
  async failed(id: string, hash: string, message: string) {
    if (!this.halves.has(id) || this.outside.get(id)?.hash !== hash) return;
    const now = Date.now();
    const failures = [...(this.failures.get(id) ?? []).filter((at) => now - at < FAILURES_WITHIN), now];
    this.failures.set(id, failures);
    if (failures.length < MOST_FAILURES) return;
    await this.set(id, false);
    this.setStopped(id, { hash, message });
    this.tell(this.find(id));
  }

  /** What the user chose in Settings for one from outside. */
  setField(id: string, name: string, value: FieldValue | null) {
    const one = this.find(id);
    const field = this.outside.has(id) && one.manifest.settings.find((other) => other.id === name);
    if (!field) throw new ProblemError('invalid', `${one.manifest.name} has no such setting.`);
    if (value !== null && !fitsField(field, value)) throw new ProblemError('invalid', `This cannot be the value of “${field.name}”.`);
    const chosen = this.fieldsOf(id);
    if (value === null) delete chosen[name];
    else chosen[name] = value;
    this.store.setSetting(ownKey(id, FIELDS), JSON.stringify(chosen));
    this.core.sawFields();
    this.tell(one);
  }

  /** What a key that the user gives now would be for. Only for the version that they have in view. */
  bindKey(id: string, keyId: string, hash: string): string {
    const outside = this.outside.get(id);
    const key = this.find(id).manifest.keys.find((one) => one.id === keyId);
    if (!outside || outside.removed || !key) throw new ProblemError('invalid', 'This plugin has no such key.');
    if (outside.hash !== hash) throw new ProblemError('too-late', 'Another version of this plugin came in use meanwhile. Your key was not kept.', 'Look where it goes now, and enter it again.');
    return bindingOf(id, outside.origin, key);
  }

  putKey(id: string, keyId: string, binding: string, given: { key: string; sealed: string }) {
    if (this.bindKey(id, keyId, this.outside.get(id)?.hash ?? '') !== binding) throw new ProblemError('too-late', 'This plugin changed meanwhile. Your key was not kept.', 'Look where it goes now, and enter it again.');
    this.keys.put(id, keyId, binding, given);
    this.tell(this.find(id));
  }

  removeKey(id: string, keyId: string) {
    this.keys.remove(id, keyId);
    this.tell(this.find(id));
  }

  openKeys(given: Parameters<PluginKeys['open']>[0]) {
    for (const id of this.keys.open(given)) this.tell(this.find(id));
  }

  /** Whether agents ask before they use it. Only the user chooses this. */
  setTool(id: string, name: string, choice: ToolChoice, hash?: string) {
    const one = this.find(id);
    this.choices.setTool(one.manifest, this.inView(id, hash).origin, name, choice);
    this.agentTools.forget(id, name);
    this.tell(one);
  }

  /** Whether the user is asked before each question of its panels to an agent. Only the user chooses this. */
  setAsksFirst(id: string, asksFirst: boolean, hash: string) {
    const one = this.find(id);
    this.choices.setAsksFirst(one.manifest, this.inView(id, hash).origin, asksFirst);
    this.tell(one);
  }

  /** Whether its panels run in the browser of the user's other devices. Only the user chooses this. */
  setDrawnAfar(id: string, isDrawnAfar: boolean, hash: string) {
    const one = this.find(id);
    this.choices.setDrawnAfar(one.manifest, this.inView(id, hash).origin, isDrawnAfar);
    this.tell(one);
  }

  /**
   * For a panel of it on another device: throws unless exactly this version is on and the user chose that it runs there. Gives what reads its files,
   * which are checked to be the ones that they agreed to.
   */
  filesAfar(id: string, hash: string): () => Promise<Map<string, Buffer>> {
    const { one: { manifest } } = this.on(id);
    const outside = this.outside.get(id);
    if (outside?.hash !== hash) throw new ProblemError('plugin-off', `Another version of ${manifest.name} is in use now.`, 'Open it again.');
    if (!this.choices.isDrawnAfar(id)) throw new ProblemError('no-access', `${manifest.name} does not run on your other devices.`, 'You can turn that on for it at Plugins.');
    return this.files.get(id)!;
  }

  /** What the user filled in to sign in. With anything else than before, what they signed in to does not count any more. */
  setAccount(id: string, accountId: string, filled: Record<string, string>, isPlain: boolean, hash: string) {
    const one = this.find(id);
    this.choices.setAccount(one.manifest, this.inView(id, hash).origin, this.accountOf(id, accountId), filled, isPlain);
    this.accounts.settle(id, this.accountsFor(id));
    this.tell(one);
  }

  /** `toSeal` is only for the app. */
  beginSignIn(id: string, accountId: string, port: number, hash: string) {
    const { origin } = this.inView(id, hash);
    const chosen = this.choices.chosen(id, this.accountOf(id, accountId));
    if (!chosen) throw new ProblemError('invalid', 'Fill in the fields above first.');
    return this.accounts.begin({ pluginId: id, accountId }, chosen, accountFor(id, origin, chosen), port);
  }

  signOut(id: string, accountId: string) {
    this.accountOf(id, accountId);
    this.accounts.remove({ pluginId: id, accountId });
    this.tell(this.find(id));
  }

  /** The user decides about the version that they have in view, and about no other one. */
  private inView(id: string, hash?: string): Outside {
    const outside = this.outside.get(id);
    if (!outside || outside.removed) throw new ProblemError('invalid', 'This plugin is not there.');
    if (hash !== undefined && outside.hash !== hash) throw new ProblemError('too-late', 'Another version of this plugin came in use meanwhile. Nothing was changed.', 'Look at it, and do it again.');
    return outside;
  }

  private accountOf(id: string, accountId: string): Account {
    const account = this.find(id).manifest.accounts.find((one) => one.id === accountId);
    if (!account) throw new ProblemError('invalid', 'This plugin has no such account.');
    return account;
  }

  /** For what a sign-in would be now. */
  private accountsFor(id: string): string[] {
    const { origin, removed } = this.outside.get(id)!;
    if (removed) return [];
    return this.find(id).manifest.accounts.flatMap((account) => {
      const chosen = this.choices.chosen(id, account);
      return chosen ? [accountFor(id, origin, chosen)] : [];
    });
  }

  private fieldsOf = (id: string) => (json(this.store.setting(ownKey(id, FIELDS))) ?? {}) as Record<string, unknown>;

  private stopped = () => (json(this.store.setting(STOPPED)) ?? {}) as Record<string, { hash: string; message: string }>;

  private setStopped(id: string, why: { hash: string; message: string } | null) {
    const { [id]: before, ...others } = this.stopped();
    if (before || why) this.store.setSetting(STOPPED, JSON.stringify(why ? { ...others, [id]: why } : others));
  }

  /** Stops it until it is put again. */
  rest = (id: string) => this.turnOff(id);

  /** It came, or something about it changed. It is on unless the user turned it off or it cannot run. */
  async putOutside(manifest: Manifest, outside: Outside, files: () => Promise<Map<string, Buffer>>) {
    const { id } = manifest;
    await this.turnOff(id);
    this.keys.settle(id, outside.removed ? [] : manifest.keys.map((key) => bindingOf(id, outside.origin, key)));
    const one: EnginePlugin = { manifest, contract: { calls: {}, topics: {} }, start: () => ({ calls: {}, topics: {}, stop: () => {} }) };
    const index = this.plugins.findIndex((other) => other.manifest.id === id);
    this.plugins.splice(index === -1 ? this.plugins.length : index, 1, one);
    this.outside.set(id, outside);
    this.files.set(id, files);
    this.choices.settle(manifest, outside.origin, outside.removed !== null);
    this.accounts.settle(id, this.accountsFor(id));
    if (!outside.problem && !outside.removed && !this.off().includes(id)) this.turnOn(one);
    this.tell(one);
  }

  /** `work` takes it out of the database, together with the news of it. */
  async dropOutside(id: string, work: () => void) {
    await this.turnOff(id);
    this.keys.settle(id, []);
    this.accounts.settle(id, []);
    this.store.write(() => {
      work();
      this.choices.forget(id);
      this.asks.forget(id);
      this.store.announce({ type: 'plugin-removed', pluginId: id });
      this.onChange();
    });
    const index = this.plugins.findIndex((one) => one.manifest.id === id);
    if (index !== -1) this.plugins.splice(index, 1);
    this.outside.delete(id);
    this.files.delete(id);
    this.told.delete(id);
  }

  /** What it keeps with the engine. */
  dataOf = (id: string) => this.store.settings(ownKey(id, ''));

  replaceData(id: string, data: { name: string; value: string }[]) {
    for (const { name } of this.dataOf(id)) this.store.removeSetting(name);
    for (const { name, value } of data) if (name.startsWith(ownKey(id, ''))) this.store.setSetting(name, value);
  }

  /** It is on again when it comes back. */
  forgetOff(id: string) {
    this.store.setSetting(OFF, JSON.stringify(this.off().filter((other) => other !== id)));
    this.setStopped(id, null);
  }

  /** The user chose one of its commands that its code does. */
  async runCommand({ pluginId, commandId, projectId, chatId }: { pluginId: string; commandId: string; projectId: string | null; chatId: string | null }) {
    const { one: { manifest } } = this.on(pluginId);
    const { hash } = this.outside.get(pluginId) ?? {};
    if (hash === undefined || !manifest.commands.some(({ id, runs }) => id === commandId && runs)) throw new ProblemError('invalid', `${manifest.name} has no such command.`);
    const isHere = chatId !== null && projectId !== null && this.store.chat(chatId)?.projectId === projectId;
    await this.codes.do({ pluginId, hash, projectId, chatId: null }, commandId, { chatId: isHere ? chatId : null }, null, { by: 'user', why: 'You chose a command for it.', chatId: isHere ? chatId : null });
  }

  showAt(watches: Watches, projectIds: string[]) {
    this.codes.showAt(watches, projectIds);
  }

  /** `from` is a plugin from outside, and without it the window of Puffin asks. */
  async call(id: string, name: string, params: unknown, from?: From, byUser = false, panel: { id: string; watches: Watches } | null = null): Promise<unknown> {
    this.asks.checkPanel(panel?.id);
    if (from) return this.callFor(from, id, name, params, { panel: panel && { id: panel.id, onLost: (end) => untilLost(panel.watches, end) }, sender: byUser ? { by: 'user', why: 'You clicked or typed in its panel.', chatId: from.chatId } : null });
    const { one, half } = this.on(id);
    if (!Object.hasOwn(one.contract.calls, name)) throw new ProblemError('invalid', `${one.manifest.name} does not know “${name}”.`);
    const { params: takes, result } = one.contract.calls[name]!;
    const given = checked(takes, params);
    const value: unknown = await half.calls[name]!(given);
    this.tell(one);
    return result.parse(value);
  }

  /** Values can come before this resolves. It ends with `watches`, with `unwatch`, or when the plugin is turned off. */
  async watch(watches: Watches, watchId: string, { pluginId, topic, params, from, panelId }: { pluginId: string; topic: string; params: unknown; from?: From | undefined; panelId?: string | undefined }, send: (value: unknown) => void, ended: (error: unknown) => void) {
    this.asks.checkPanel(panelId);
    if (from) return this.watchFor(from, watches, watchId, { pluginId, topic, params }, send, ended);
    const { one, half } = this.on(pluginId);
    if (!Object.hasOwn(one.contract.topics, topic)) throw new ProblemError('invalid', `${one.manifest.name} has no “${topic}”.`);
    if (watches.has(watchId)) throw new ProblemError('invalid', 'This is followed already.');
    const { params: takes, value } = one.contract.topics[topic]!;
    const given = checked(takes, params);
    await this.follow(watches, watchId, [pluginId], (next, refuse) => half.topics[topic]!(given, next, refuse), (next) => send(value.parse(next)), ended);
  }

  /** `ids` are the plugins with which it ends. */
  private async follow(watches: Watches, watchId: string, ids: string[], start: (send: (next: TopicValue<Contract, string>) => void, refuse: (error: unknown) => void) => ReturnType<EngineHalf<Contract>['topics'][string]>, send: (value: unknown) => void, ended: (error: unknown) => void) {
    const all = ids.map((id) => this.followed.get(id)!);
    let hasEnded = false;
    let stop: (() => void) | null = null;
    const end = () => {
      if (hasEnded) return;
      hasEnded = true;
      watches.delete(watchId);
      for (const one of all) one.delete(end);
      stop?.();
    };
    watches.set(watchId, end);
    this.windows.add(watches);
    for (const one of all) one.add(end);
    try {
      stop = await start((next) => {
        if (!hasEnded) send(next);
      }, (error) => {
        if (hasEnded) return;
        end();
        ended(error);
      });
      if (hasEnded) (stop)(); // While it was starting.
    } catch (error) {
      end();
      throw error;
    }
  }

  // ---- For plugins from outside ----

  /** Only as long as it is on, and only for the version that the user agreed to. */
  private askerOf(from: From, { isCode = false, bounds = null, sender = null, panel = null }: As = {}) {
    const { one } = this.on(from.pluginId);
    if (this.outside.get(from.pluginId)?.hash !== from.hash) throw new ProblemError('plugin-off', `Another version of ${one.manifest.name} is in use now.`, 'Open it again.');
    return { from, manifest: one.manifest, gate: new Gate(this.store, (place) => this.chats.folderOf(place), one.manifest, from), isCode, bounds, sender, panel, stopped: this.stops.get(from.pluginId)!.signal };
  }

  private async callFor(from: From, id: string, name: string, params: unknown, as: As = {}): Promise<unknown> {
    const { isCode = false, bounds = null } = as;
    const isSealed = bounds === 'reads';
    const asker = this.askerOf(from, as);
    // The only thing that it can do at all. What it can ask is in `fetch` itself.
    if (bounds !== null && !isSealed && !(id === CORE && name === 'fetch')) throw new ProblemError('no-access', 'A tool that only fetches cannot do this.', 'Its author can leave “fetches” out of plugin.json, and then the user is asked each time.');
    const sealed = () => new ProblemError('no-access', 'A tool that only reads cannot do this.', 'Its author can say in plugin.json that it does more, and then the user is asked.');
    if (id === CORE) {
      if (!Object.hasOwn(core.calls, name)) throw unknown(CORE, name);
      const { params: takes, result, permission } = core.calls[name as keyof typeof core.calls];
      if (isSealed && !SEALED_CALLS.has(name)) throw sealed();
      if (permission) asker.gate.has(permission);
      return result.parse(await this.core.call(name, checked(takes, params), asker));
    }
    if (id === from.pluginId && !isCode) return this.codes.do(from, name, params); // A panel, of its own code.
    const { one, half } = this.on(id);
    if (this.outside.has(id) || !Object.hasOwn(one.contract.calls, name)) throw unknown(id, name);
    const asked = one.contract.calls[name]!;
    if (isSealed && !asked.permission?.endsWith(':read')) throw sealed();
    const given = checked(asked.params, params);
    const cut = await asker.gate.open(id, name, asked, given);
    const writes = id === 'files' && name === 'write' ? (given as { place: Place; path: string; version: string | null }) : null;
    const key = writes && JSON.stringify([from.pluginId, writes.place, writes.path]);
    // What the user or an agent wrote stays for 14 days, and not each step of the plugin itself.
    if (writes && writes.version !== null && this.written.get(key!) !== writes.version) await copyAside((await this.chats.folderOf(writes.place)).folder, writes.path, asker.manifest.name, this.kept);
    const value = asked.result.parse(await half.calls[name]!(given));
    if (writes) this.written.set(key!, (value as { version: string }).version);
    this.tell(one);
    return cut(value);
  }

  private async watchFor(from: From, watches: Watches, watchId: string, { pluginId, topic, params }: { pluginId: string; topic: string; params: unknown }, send: (value: unknown) => void, ended: (error: unknown) => void) {
    const asker = this.askerOf(from);
    if (watches.has(watchId)) throw new ProblemError('invalid', 'This is followed already.');
    if (pluginId === CORE) {
      if (!Object.hasOwn(core.topics, topic)) throw unknown(CORE, topic);
      const { params: takes, permission } = core.topics[topic as keyof typeof core.topics];
      if (permission) asker.gate.has(permission);
      checked(takes, params);
      return this.follow(watches, watchId, [from.pluginId], (next) => (topic === 'settings' ? this.core.settings(() => fieldValues(asker.manifest.settings, this.fieldsOf(from.pluginId)), next) : this.core.chats(asker, next)), send, ended);
    }
    const { one, half } = this.on(pluginId);
    if (this.outside.has(pluginId) || !Object.hasOwn(one.contract.topics, topic)) throw unknown(pluginId, topic);
    const asked = one.contract.topics[topic]!;
    const given = checked(asked.params, params);
    const cut = await asker.gate.open(pluginId, topic, asked, given);
    // One after another, because looking at a value takes a moment.
    let last = Promise.resolve();
    const fail = (error: unknown) => {
      if (!watches.has(watchId)) return;
      watches.get(watchId)!();
      ended(error);
    };
    await this.follow(watches, watchId, [pluginId, from.pluginId], (next, refuse) => half.topics[topic]!(given, next, refuse), (next) => {
      const value = asked.value.parse(next);
      last = last.then(async () => {
        const left = await cut(value);
        if (watches.has(watchId)) send(left);
      }).catch(fail);
    }, ended);
  }

  async close() {
    await this.codes.close();
    await Promise.all([...this.halves.keys()].map((id) => this.turnOff(id)));
  }

  private turnOn(one: EnginePlugin) {
    const { id } = one.manifest;
    if (this.areOut && this.outside.has(id)) return;
    this.followed.set(id, new Set());
    this.halves.set(id, one.start(this.hostOf(one)));
    if (this.outside.has(id)) this.codes.look();
  }

  private async turnOff(id: string) {
    const half = this.halves.get(id);
    this.halves.delete(id);
    this.stops.get(id)?.abort();
    for (const end of [...(this.followed.get(id) ?? [])]) end();
    this.followed.delete(id);
    await this.codes.stop(id);
    try {
      await half?.stop();
    } catch (error) {
      logFault(`stopping the plugin ${id}`, error);
    }
  }

  /** Of a program that works in this folder. */
  private placeOf(folder: string | null): Place | null {
    if (folder === null) return null;
    const isIn = (top: string) => isInside(realPath(top), folder);
    for (const { id: chatId, repositories } of this.store.chats())
      for (const { repositoryId, worktree } of repositories) if (worktree && isIn(worktree.folder)) return { kind: 'copy', chatId, repositoryId };
    const own = this.store.repositories().filter((one) => one.trustedAt !== null && isIn(one.folder)).sort((a, b) => b.folder.length - a.folder.length)[0];
    return own ? { kind: 'own', repositoryId: own.id } : null;
  }

  private hostOf(one: EnginePlugin): Host {
    const { store } = this;
    /** What it is doing elsewhere ends with it. */
    const stopping = new AbortController();
    this.stops.set(one.manifest.id, stopping);
    const topOf = (id: string) => repositoryOf(this.trusted(id).folder);
    const own = (key: string) => ownKey(one.manifest.id, key);
    const write = (changes: Record<string, unknown>) => store.write(() => {
      for (const [key, value] of Object.entries(changes)) {
        if (value === undefined) store.removeSetting(own(key));
        else store.setSetting(own(key), JSON.stringify(value));
      }
    });
    return {
      folderOf: (place) => this.chats.folderOf(place),
      inTurn: (repositoryId, work) => this.moves.inTurn(repositoryId, work),
      moves: this.moves,
      git: (folder, args, { looksAtFiles, isUtf8, ...options } = {}) => (looksAtFiles ? lookAtFiles(folder, args, options) : git(folder, args, { ...options, isWhole: true, ...(isUtf8 && { env: { LC_ALL: shell.utf8 } }) })),
      takeAway: (folder, path) => takeAway(folder, path, one.manifest.name, this.kept),
      remote: {
        tip: (id, at) => topOf(id).then((top) => tipOf(top, at, stopping.signal)),
        fetch: (id, at, as) => this.moves.inTurn(id, async () => fetchTip(await topOf(id), at, as, stopping.signal)),
        // One that is on its way is not cut off: the next look says whether it arrived.
        push: (id, at, commit, base) => this.moves.inTurn(id, async () => pushCommit(await topOf(id), at, commit, base, new AbortController().signal)),
      },
      pullsSeen: (repositoryId, pulls) => this.onPulls(repositoryId, pulls),
      mergedBranch: async (repositoryId, branch) => {
        const sides = await this.chats.mergedBranch(repositoryId, branch);
        if (branch.remove) this.acted();
        return sides;
      },
      env: shellEnv,
      fault: logFault,
      acted: this.acted,
      isInView: () => this.isInView(),
      onActed: (tell) => {
        this.onActed.add(tell);
        return () => void this.onActed.delete(tell);
      },
      onUser: (tell) => {
        this.onUser.add(tell);
        return () => void this.onUser.delete(tell);
      },
      onSignedIn: (tell) => {
        this.onSignedIn.add(tell);
        return () => void this.onSignedIn.delete(tell);
      },
      changed: () => {
        // Something of it can end after it was turned off, or while the engine closes and it is not turned off yet.
        if (store.isOpen && this.halves.has(one.manifest.id)) this.tell(one);
      },
      did: ({ id, ...rest }, changes = {}) => store.write(() => {
        write(changes);
        store.did({ ...rest, id: `${one.manifest.id}:${id}` });
      }),
      store: {
        get: (key) => json(store.setting(own(key))),
        list: (prefix) => store.settings(own(prefix)).map(({ name, value }) => ({ key: name.slice(own('').length), value: json(value) })),
        write,
      },
      listener: async (port) => {
        const found = (await ports.listeners()).get(port);
        return found ? { program: found.program, place: this.placeOf(await processes.folderOf(found.pid)) } : null;
      },
      repositories: () => store.repositories().flatMap(({ id, folder, trustedAt }) => (trustedAt === null ? [] : [{ id, folder }])),
      project: (id) => store.project(id),
      projects: () => store.projects(),
      agents: {
        get: (id) => this.chats.agentList().find((agent) => agent.id === id),
        lookAgain: () => this.chats.findAgents('inTrouble'),
        usual: (can) => this.chats.usual(can),
      },
      chats: {
        get: (chatId) => store.chat(chatId),
        of: (messageId) => store.received(messageId) ?? undefined,
        linked: (chatId) => {
          const all = store.items(chatId).flatMap((item) => (item.kind === 'text' && item.from === 'user' ? sourcesOf(item) : []));
          return [...new Map(all.map((one) => [one.url, one])).values()];
        },
        now: (chatId) => this.chats.now(chatId),
        atWork: () => this.chats.atWork(),
        start: (params, { said, ofOthers, title, schedule, mayStart } = {}) => this.chats.startChat(params, { ofOthers, title, schedule, mayStart, ...(said !== undefined && { read: () => Promise.resolve([{ text: said, isCut: false }]) }) }),
        cannotCopy: (projectId) => this.chats.cannotCopy(projectId),
        open: (params, { alone, forPull, ofOthers, onPull } = {}) => this.chats.openChat(params, alone, forPull, ofOthers, onPull),
        remove: (chatId) => this.chats.removeChat(chatId),
        rest: (chatId) => this.chats.rest(chatId),
        tellOfRound: (chatId, facts) => this.chats.tellOfRound(chatId, facts),
        work: (chatId, message) => this.chats.workOf(chatId, message),
        runTests: (chatId, asksWhy) => this.chats.runTests(chatId, asksWhy),
        openFor: (chatId, places) => this.chats.openFor(chatId, places),
        stop: (chatId) => this.chats.stopTurn(chatId),
        signedOut: (agentId) => this.chats.signedOut(agentId),
        fullNow: (agentId, modelId) => this.chats.fullNow(agentId, modelId),
        hasRoom: (agentId) => this.chats.hasRoom(agentId),
        leftOut: (chatId) => this.chats.leftOut(chatId),
        didNothing: (turnId) => this.chats.didNothing(turnId),
        afterTurn: (chatId, messageId) => {
          const turn = store.lastTurn(chatId);
          if (!turn) return Promise.reject(new ProblemError('not-found', 'This chat does not exist any more.'));
          if (!this.isAtWork(chatId) && !this.isWaiting(chatId, messageId)) return Promise.resolve(turn);
          return new Promise((go) => this.waiting.set(chatId, [...(this.waiting.get(chatId) ?? []), { messageId, go }]));
        },
        goOn: (chatId, message) => this.chats.goOn(chatId, message),
        ask: (chatId, text, messageId) => this.chats.askFor(chatId, text, messageId),
        tookBack: (messageId) => store.received(tookBackKey(messageId)) !== null,
        item: (itemId) => store.item(itemId),
        steps: (chatId) => store.items(chatId).filter((item) => item.kind === 'step'),
        addItem: (chatId, item, id = newId()) => {
          if (store.item(id)) return id;
          const turn = store.lastTurn(chatId);
          if (!turn) throw new ProblemError('not-found', 'This chat does not exist any more.');
          const added: Item = { id, chatId, turnId: turn.id, number: store.nextItemNumber(chatId), createdAt: Date.now(), ...item };
          store.putItem(added);
          return added.id;
        },
        changeItem: (itemId, change) => {
          const item = store.item(itemId);
          if (item) store.putItem({ ...item, ...change } as Item);
        },
      },
    };
  }

  private trusted(id: string) {
    const known = this.store.repository(id);
    if (!known || known.trustedAt === null) throw new ProblemError('not-trusted', 'You do not trust this folder any more.', 'Look at what it brings, and trust it first.');
    return known;
  }

  /** Only when something is different, because it is asked after each call. */
  private tell(one: EnginePlugin) {
    const plugin = this.shown(one);
    const now = JSON.stringify([plugin.isOn, plugin.running, plugin.waits, plugin.outside]);
    if (this.told.get(plugin.id) === now) return;
    this.told.set(plugin.id, now);
    this.store.announce({ type: 'plugin', plugin });
    this.onChange();
  }

  private shown({ manifest }: EnginePlugin): Plugin {
    const half = this.halves.get(manifest.id);
    const outside = this.outsideOf(manifest.id);
    const waits = outside ? [] : (half?.waits?.() ?? []); // The Inbox is one list that nobody from outside writes in.
    return { id: manifest.id, manifest, isOn: !!half, running: half?.running?.() ?? [], ...(waits.length && { waits }), outside };
  }

  private outsideOf(id: string): Outside | null {
    const known = this.outside.get(id);
    if (!known) return null;
    const { settings: fields } = this.find(id).manifest;
    const chosen = this.fieldsOf(id);
    const outside = { ...known, shown: this.codes.shownBy(id), keys: this.keys.states(id), accounts: this.accountsShown(id), tools: this.choices.tools(id), asksFirst: this.choices.asksFirst(id), isDrawnAfar: this.choices.isDrawnAfar(id), isAfarLapsed: this.choices.isAfarLapsed(id), asked: this.asks.used(id), settings: Object.fromEntries(Object.entries(chosen).filter(([name, value]) => fields.some((field) => field.id === name && fitsField(field, value)))) as Record<string, FieldValue> };
    const why = this.stopped()[id];
    if (why?.hash !== outside.hash) return outside; // Another version has a new chance.
    return { ...outside, stopped: { code: 'command-failed', message: `Puffin turned this plugin off, because it went wrong three times in ten minutes. The last time: ${why.message}`, fix: 'Turn it on to try it again, or look for an update.' } };
  }

  private accountsShown = (id: string): Record<string, GivenAccount> => Object.fromEntries(this.find(id).manifest.accounts.map((account) => {
    const state = this.accounts.stateOf({ pluginId: id, accountId: account.id });
    return [account.id, { ...state, state: this.choices.chosen(id, account) ? state.state : 'fill', ...this.choices.account(id, account) }];
  }));

  private find(id: string): EnginePlugin {
    const one = this.plugins.find(({ manifest }) => manifest.id === id);
    if (!one) throw new ProblemError('not-found', `There is no plugin “${id}”.`);
    return one;
  }

  private on(id: string) {
    const one = this.find(id);
    const half = this.halves.get(id);
    if (!half) throw new ProblemError('plugin-off', `${one.manifest.name} is turned off.`, 'Turn it on in Settings.');
    return { one, half };
  }

  private off(): string[] {
    return (json(this.store.setting(OFF)) as string[] | undefined) ?? [];
  }
}

/** Calls `end` when this connection is lost. Returns what takes that away. */
function untilLost(watches: Watches, end: () => void): () => void {
  const name = `ask:${newId()}`;
  watches.set(name, end);
  return () => void watches.delete(name);
}

const unknown = (id: string, name: string) => new ProblemError('invalid', `There is no “${id}.${name}” for a plugin.`, 'Its author has to repair this.');

/** The name of a setting that belongs to a plugin. */
const ownKey = (id: string, key: string) => `plugin:${id}:${key}`;

/** With the files as they are now, without a change to the index of the user. */
const lookAtFiles = (top: string, args: string[], { input, signal }: { input?: string; signal?: AbortSignal }) =>
  withOwnSettings(top, { filters: true, isReadOnly: true }, async (run, index) => {
    const head = await git(top, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']).catch(() => null);
    if (head) await writeFile(join(dirname(index), 'HEAD'), `${head}\n`);
    return run(args, input, { signal, isWhole: true });
  });

/** Beside what Accept replaced. */
export const takeAway = (folder: string, path: string, name: string, kept: string) => putAside(folder, path, kept, { kind: 'removed-file', what: `Removed by the user, in ${name}.` });

/** The same, and the file stays there too. One that is not there is not kept. */
const copyAside = (folder: string, path: string, name: string, kept: string) =>
  putAside(folder, path, kept, { kind: 'replaced', what: `Replaced by the plugin ${name}.` }, (from, to) => copyFile(from, to, constants.COPYFILE_FICLONE)).catch((error: unknown) => {
    if (error instanceof ProblemError && error.problem.code === 'not-found') return;
    throw error instanceof ProblemError ? new ProblemError('no-access', `Puffin could not keep what is in ${path} now, so nothing was changed.`, 'Change it yourself in the editor.') : error;
  });

async function putAside(folder: string, path: string, kept: string, about: Parameters<typeof moveAside>[2], bring?: Parameters<typeof moveAside>[3]): Promise<string> {
  try {
    if (!isWithin(folder, path)) throw new ProblemError('no-access', `${path} leads out of this folder. Nothing was changed.`);
    // The folder of git that all its worktrees share, because that is where the list of what is kept looks.
    const place = keptPlaceOf(kept, folder) ?? (await gitFoldersOf(folder).then(({ common }) => keptInGit(common), () => null));
    if (!place) throw new ProblemError('no-access', `Puffin has no place on this disk to keep ${path}. Nothing was changed.`, 'Remove it in the Finder or a terminal.');
    return await moveAside(place, join(folder, path), about, bring);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'EXDEV') throw new ProblemError('no-access', `${path} is on another disk than where Puffin keeps what is removed. Nothing was changed.`, 'Remove it in the Finder or a terminal.');
    if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') throw new ProblemError('no-access', `The system does not let Puffin remove ${path}. Nothing was changed.`);
    if (code === 'ENOENT') throw new ProblemError('not-found', `${path} is not there any more.`);
    throw error;
  }
}

function checked(shape: Contract['calls'][string]['params'], value: unknown): unknown {
  const result = shape.safeParse(value);
  if (!result.success) throw new ProblemError('invalid', result.error.issues[0]!.message);
  return result.data;
}

const json = (text: string | null): unknown => (text === null ? undefined : JSON.parse(text));

