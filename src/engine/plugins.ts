import { randomUUID as newId } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { AgentTool, Contract, EngineHalf, EnginePlugin, Host, ToolTurn, TopicValue } from '../plugin-api/index.ts';
import { ProblemError, type Change, type Item, type Manifest, type Outside, type Place, type Plugin, type Source, type Turn } from '../protocol/index.ts';
import { git, gitFoldersOf, repositoryOf, withOwnSettings } from './git.ts';
import { isWithin, keptInGit, keptPlaceOf, moveAside } from './kept.ts';
import { logFault } from './log.ts';
import type { Chats } from './chats.ts';
import type { Moves } from './moves.ts';
import { isInside, realPath } from './paths.ts';
import { listeners, workingFolder } from './ports.ts';
import { fetchTip, pushCommit, tipOf } from './push.ts';
import { shellEnv } from './shell-env.ts';
import type { Store } from './store.ts';

/** What one connection follows, by the id that the window gave it. Each ends once. */
export type Watches = Map<string, () => void>;

/** The setting that holds the ids of the plugins that are off. */
const OFF = 'plugins-off';

/** What comes within this time counts as one, in milliseconds. */
const TOGETHER = 50;

/** Turns plugins on and off, checks what goes in and out, and passes it on. Knows nothing of any single one. */
export class Plugins {
  private readonly halves = new Map<string, EngineHalf<Contract>>();
  /** What is followed of a plugin, to end it when that is turned off. */
  private readonly followed = new Map<string, Set<() => void>>();
  /** Who waits for the end of a turn, by chat. */
  private readonly waiting = new Map<string, ((turn: Turn) => void)[]>();
  private readonly stops = new Map<string, AbortController>();
  private readonly told = new Map<string, string>();
  private readonly plugins: EnginePlugin[];
  /** What is known of those from outside, by id. */
  private readonly outside = new Map<string, Outside>();
  private readonly onActed = new Set<() => void>();
  private readonly onUser = new Set<() => void>();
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
  ) {
    this.plugins = [...builtIn];
  }

  start() {
    for (const one of this.plugins) if (!this.off().includes(one.manifest.id)) this.turnOn(one);
  }

  list(): Plugin[] {
    return this.plugins.map((one) => this.shown(one));
  }

  /** Something of them runs that the user would miss. */
  isRunning(): boolean {
    return this.list().some(({ running }) => running.length > 0);
  }

  /** Every change of the engine. */
  saw(change: Change) {
    if (change.type === 'turn' || (change.type === 'item' && change.item.kind === 'step' && change.item.state !== 'working')) this.acted();
    if (change.type !== 'turn' && change.type !== 'chat') return;
    const chat = change.type === 'chat' ? change.chat : this.store.chat(change.turn.chatId);
    const chatId = chat?.lead?.chatId ?? chat?.id;
    const waiting = chatId !== undefined && this.waiting.get(chatId);
    if (!waiting || this.isAtWork(chatId)) return;
    this.waiting.delete(chatId);
    const turn = this.store.lastTurn(chatId)!;
    for (const go of waiting) go(turn);
  }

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

  /** The user is here, and did something. */
  userActed() {
    for (const tell of [...this.onUser]) tell();
  }

  private isInView(): boolean {
    for (const watches of this.windows) if (!watches.size) this.windows.delete(watches); // It is closed, or follows nothing.
    return [...this.windows].some((watches) => !this.hidden.has(watches));
  }

  /** What stands behind something that a chat is about. */
  read(source: Source): Promise<string> {
    const half = [...this.halves.values()].find((one) => 'read' in one);
    if (!half) throw new ProblemError('plugin-off', 'Git is turned off, so Puffin cannot read this.', 'Turn it on in Settings, or paste the text yourself.');
    return half.read!(source);
  }

  /** What the agent of this chat gets from all of them. */
  tools(chatId: string, turn: ToolTurn): AgentTool[] {
    return [...this.halves].flatMap(([id, half]) => (half.tools?.(chatId, turn) ?? []).filter(({ name }) => name.startsWith('propose_') || (id === 'browser' && name.startsWith('browser_'))));
  }

  async set(id: string, isOn: boolean) {
    const one = this.find(id);
    const { problem, removed } = this.outside.get(id) ?? {};
    if (isOn && removed) throw new ProblemError('plugin-off', 'You removed this plugin.', 'Bring it back first.');
    if (isOn && problem) throw new ProblemError(problem.code, problem.message, problem.fix);
    const off = this.off().filter((other) => other !== id);
    this.store.setSetting(OFF, JSON.stringify(isOn ? off : [...off, id]));
    if (isOn && !this.halves.has(id)) this.turnOn(one);
    if (!isOn) await this.turnOff(id);
    this.tell(one);
  }

  // ---- From outside ----

  readonly problemOf = (id: string) => this.outside.get(id)?.problem ?? null;

  /** Stops it until it is put again. */
  rest = (id: string) => this.turnOff(id);

  /** It came, or something about it changed. It is on unless the user turned it off or it cannot run. */
  async putOutside(manifest: Manifest, outside: Outside) {
    const { id } = manifest;
    await this.turnOff(id);
    const one: EnginePlugin = { manifest, contract: { calls: {}, topics: {} }, start: () => ({ calls: {}, topics: {}, stop: () => {} }) };
    const index = this.plugins.findIndex((other) => other.manifest.id === id);
    this.plugins.splice(index === -1 ? this.plugins.length : index, 1, one);
    this.outside.set(id, outside);
    if (!outside.problem && !outside.removed && !this.off().includes(id)) this.turnOn(one);
    this.tell(one);
  }

  /** `work` takes it out of the database, together with the news of it. */
  async dropOutside(id: string, work: () => void) {
    await this.turnOff(id);
    this.store.write(() => {
      work();
      this.store.announce({ type: 'plugin-removed', pluginId: id });
    });
    const index = this.plugins.findIndex((one) => one.manifest.id === id);
    if (index !== -1) this.plugins.splice(index, 1);
    this.outside.delete(id);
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
  }

  async call(id: string, name: string, params: unknown): Promise<unknown> {
    const { one, half } = this.on(id);
    if (!Object.hasOwn(one.contract.calls, name)) throw new ProblemError('invalid', `${one.manifest.name} does not know “${name}”.`);
    const { params: takes, result } = one.contract.calls[name]!;
    const given = checked(takes, params);
    const value: unknown = await half.calls[name]!(given);
    this.tell(one);
    return result.parse(value);
  }

  /** Values can come before this resolves. It ends with `watches`, with `unwatch`, or when the plugin is turned off. */
  async watch(watches: Watches, watchId: string, { pluginId, topic, params }: { pluginId: string; topic: string; params: unknown }, send: (value: unknown) => void, ended: (error: unknown) => void) {
    const { one, half } = this.on(pluginId);
    if (!Object.hasOwn(one.contract.topics, topic)) throw new ProblemError('invalid', `${one.manifest.name} has no “${topic}”.`);
    if (watches.has(watchId)) throw new ProblemError('invalid', 'This is followed already.');
    const { params: takes, value } = one.contract.topics[topic]!;
    const given = checked(takes, params);

    const all = this.followed.get(pluginId)!;
    let hasEnded = false;
    let stop: (() => void) | null = null;
    const end = () => {
      if (hasEnded) return;
      hasEnded = true;
      watches.delete(watchId);
      all.delete(end);
      stop?.();
    };
    watches.set(watchId, end);
    this.windows.add(watches);
    all.add(end);
    try {
      stop = await half.topics[topic]!(given, (next: TopicValue<Contract, string>) => {
        if (!hasEnded) send(value.parse(next));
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

  async close() {
    await Promise.all([...this.halves.keys()].map((id) => this.turnOff(id)));
  }

  private turnOn(one: EnginePlugin) {
    const { id } = one.manifest;
    this.followed.set(id, new Set());
    this.halves.set(id, one.start(this.hostOf(one)));
  }

  private async turnOff(id: string) {
    const half = this.halves.get(id);
    this.halves.delete(id);
    this.stops.get(id)?.abort();
    for (const end of [...(this.followed.get(id) ?? [])]) end();
    this.followed.delete(id);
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
    return {
      folderOf: (place) => this.chats.folderOf(place),
      inTurn: (repositoryId, work) => this.moves.inTurn(repositoryId, work),
      moves: this.moves,
      git: (folder, args, { looksAtFiles, isUtf8, ...options } = {}) => (looksAtFiles ? lookAtFiles(folder, args, options) : git(folder, args, { ...options, isWhole: true, ...(isUtf8 && { env: { LC_ALL: process.platform === 'darwin' ? 'en_US.UTF-8' : 'C.UTF-8' } }) })),
      takeAway: (folder, path) => takeAway(folder, path, one.manifest.name, this.kept),
      remote: {
        tip: (id, at) => topOf(id).then((top) => tipOf(top, at, stopping.signal)),
        fetch: (id, at, as) => this.moves.inTurn(id, async () => fetchTip(await topOf(id), at, as, stopping.signal)),
        // One that is on its way is not cut off: the next look says whether it arrived.
        push: (id, at, commit, base) => this.moves.inTurn(id, async () => pushCommit(await topOf(id), at, commit, base, new AbortController().signal)),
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
      changed: () => {
        if (this.halves.has(one.manifest.id)) this.tell(one); // Something of it can end after it was turned off.
      },
      store: {
        get: (key) => json(store.setting(own(key))),
        list: (prefix) => store.settings(own(prefix)).map(({ name, value }) => ({ key: name.slice(own('').length), value: json(value) })),
        write: (changes) => store.write(() => {
          for (const [key, value] of Object.entries(changes)) {
            if (value === undefined) store.removeSetting(own(key));
            else store.setSetting(own(key), JSON.stringify(value));
          }
        }),
      },
      listener: async (port) => {
        const found = (await listeners()).get(port);
        return found ? { program: found.program, place: this.placeOf(await workingFolder(found.pid)) } : null;
      },
      repositories: () => store.repositories().flatMap(({ id, folder, trustedAt }) => (trustedAt === null ? [] : [{ id, folder }])),
      project: (id) => store.project(id),
      agents: {
        get: (id) => this.chats.agentList().find((agent) => agent.id === id),
        lookAgain: () => this.chats.findAgents('inTrouble'),
      },
      chats: {
        get: (chatId) => store.chat(chatId),
        of: (messageId) => store.received(messageId) ?? undefined,
        now: (chatId) => this.chats.now(chatId),
        start: (params, { said, ofOthers, title, schedule, mayStart } = {}) => this.chats.startChat(params, { ofOthers, title, schedule, mayStart, ...(said !== undefined && { read: () => Promise.resolve(said) }) }),
        cannotCopy: (projectId) => this.chats.cannotCopy(projectId),
        open: (params, { alone } = {}) => this.chats.openChat(params, alone),
        work: (chatId, message) => this.chats.workOf(chatId, message),
        runTests: (chatId, asksWhy) => this.chats.runTests(chatId, asksWhy),
        openFor: (chatId, places) => this.chats.openFor(chatId, places),
        stop: (chatId) => this.chats.stopTurn(chatId),
        signedOut: (agentId) => this.chats.signedOut(agentId),
        didNothing: (turnId) => this.chats.didNothing(turnId),
        afterTurn: (chatId) => {
          const turn = store.lastTurn(chatId);
          if (!turn) return Promise.reject(new ProblemError('not-found', 'This chat does not exist any more.'));
          if (!this.isAtWork(chatId)) return Promise.resolve(turn);
          return new Promise((resolve) => this.waiting.set(chatId, [...(this.waiting.get(chatId) ?? []), resolve]));
        },
        goOn: (chatId, message) => this.chats.goOn(chatId, message),
        ask: (chatId, text) => this.chats.askFor(chatId, text),
        item: (itemId) => store.item(itemId),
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
    const now = JSON.stringify([plugin.isOn, plugin.running, plugin.outside]);
    if (this.told.get(plugin.id) === now) return;
    this.told.set(plugin.id, now);
    this.store.announce({ type: 'plugin', plugin });
  }

  private shown({ manifest }: EnginePlugin): Plugin {
    const half = this.halves.get(manifest.id);
    return { id: manifest.id, manifest, isOn: !!half, running: half?.running?.() ?? [], outside: this.outside.get(manifest.id) ?? null };
  }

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
export async function takeAway(folder: string, path: string, name: string, kept: string): Promise<string> {
  try {
    if (!isWithin(folder, path)) throw new ProblemError('no-access', `${path} leads out of this folder. Nothing was changed.`);
    // The folder of git that all its worktrees share, because that is where the list of what is kept looks.
    const place = keptPlaceOf(kept, folder) ?? (await gitFoldersOf(folder).then(({ common }) => keptInGit(common), () => null));
    if (!place) throw new ProblemError('no-access', `Puffin has no place on this disk to keep ${path}. Nothing was changed.`, 'Remove it in the Finder or a terminal.');
    return await moveAside(place, join(folder, path), { kind: 'removed-file', what: `Removed by the user, in ${name}.` });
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

