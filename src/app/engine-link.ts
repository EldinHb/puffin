import type { WebContents } from 'electron';
import { randomUUID } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { closeSync, openSync } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { EngineMessage, FreshStart, PageWork, PluginKey, ProblemError, readLines, STUDIO, StudioJob, toProblem, type Bare, type FreshStartReply, type ClientMessage, type Did, type Params, type Problem, type Result, type StudioDid } from '../protocol/index.ts';
import { listenFor, type Loopback } from './loopback.ts';
import type { Safe } from './safe.ts';
import { withoutNodeSettings } from '../system/node-settings.ts';
import { startProblem } from '../system/problems.ts';
import { endEngine, watch } from './engine-process.ts';
import type { Home } from './home.ts';
import { withoutOutside } from './starts.ts';

/** What the preload receives. "open" means: say hello now. */
export type LinkEvent = EngineMessage | { type: 'open' } | { type: 'offline' | 'stuck'; problem: Problem | null };

/** What the app itself asks of the engine. */
type Asked = 'callPlugin' | 'watchPlugin' | 'unwatchPlugin' | 'pluginFailed' | 'panelClosed' | 'leaveOutPlugins' | 'bindPluginKey' | 'putPluginKey' | 'closedPluginKeys' | 'openPluginKeys' | 'beginPluginSignIn' | 'answerPluginSignIn' | 'cancelPluginSignIn' | 'closedPluginAccounts' | 'openPluginAccounts';

const WORK = 'app:work';
/** For the page that says to go back, in milliseconds. */
const LAST_ANSWER = 1000;
const START_TIME = 10_000;
const RETRY_AFTER = 500;
/** When the engine said why it cannot start, trying again helps only after the user did something. */
const RETRY_KNOWN_AFTER = 3000;
/** In characters. A snapshot or a whole chat is one message. */
const LONGEST_MESSAGE = 256 * 1024 * 1024;

/** Keeps one window connected to the engine, starts the engine when there is none, and passes messages on. */
export class EngineLink {
  private readonly stopped = new AbortController();
  private socket: Socket | null = null;
  private isStuck = false;
  /** What the app itself asked and follows, such as for the panel of a plugin. */
  private readonly asked = new Map<number, { resolve: (value: never) => void; reject: (error: unknown) => void }>();
  private readonly followed = new Map<string, { send: (value: unknown) => void; ended: (problem: Problem) => void }>();
  /** Requests of the app itself. The window counts up from 0, so these count down. */
  private count = 0;
  private isWorking = false;
  /** Ends the wait for the user, when the database is damaged. */
  private readonly madeFresh = new EventTarget();

  constructor(
    private readonly window: WebContents,
    private readonly home: Home,
    /** Chosen by the page. Goes with every event, so that it can tell its connections apart. */
    readonly connection: number,
    /** The browser, which is here and not in the engine. */
    private readonly browser: {
      /** All projects that there are, each time that the engine sends everything. */
      onProjects(projectIds: string[]): void;
      onWork(work: PageWork, tell: (id: string, did: Did) => void): void;
      onLeft(): void;
      /** A chat was removed, or with null the plugin was turned off. No page of it may stay on the window. */
      onGone(chatId: string | null): void;
    },
    /** Each plugin that changed or came. `hash` is null when it is off, gone, or not from outside. */
    private readonly onPlugin: (id: string, hash: string | null) => void,
    private readonly bare: Bare | null,
    private readonly safe: Safe,
    /** The browser of the user. */
    private readonly openOutside: (address: string) => Promise<void>,
    /** What an agent wants to try in a preview. */
    private readonly onTry: (job: StudioJob, tell: (id: string, did: StudioDid) => void) => void = () => {},
  ) {
    void this.keepConnected();
  }

  send(message: ClientMessage) {
    try {
      this.socket?.write(`${JSON.stringify(message)}\n`);
    } catch {
      this.socket?.destroy(); // Not something that fits in JSON. The page hears that it is offline.
    }
  }

  /** Asks something for the app itself. */
  ask<M extends Asked>(method: M, params: Params<M>): Promise<Result<M>> {
    return new Promise((resolve, reject) => {
      if (!this.isKnown) return reject(new ProblemError('offline', 'Puffin’s engine is not there now.', 'Try again in a moment.'));
      this.asked.set(this.request(method, params), { resolve, reject });
    });
  }

  /** Values can come before this resolves. Returns what ends it. */
  async watch(params: Omit<Params<'watchPlugin'>, 'watchId'>, send: (value: unknown) => void, ended: (problem: Problem) => void): Promise<() => void> {
    const watchId = `app:${randomUUID()}`;
    this.followed.set(watchId, { send, ended });
    try {
      await this.ask('watchPlugin', { watchId, ...params });
    } catch (error) {
      this.followed.delete(watchId);
      throw error;
    }
    return () => {
      if (this.followed.delete(watchId)) void this.ask('unwatchPlugin', { watchId }).catch(() => {});
    };
  }

  /** Only one that hangs. What it was doing is stopped, and can be continued. */
  async restartEngine() {
    if (!this.isStuck) return;
    await endEngine(this.home);
    this.socket?.destroy();
  }

  async startFresh(): Promise<FreshStartReply> {
    const engine = startEngine(this.home, 'start-fresh');
    let printed = '';
    engine.stdout!.setEncoding('utf8').on('data', (text: string) => (printed += text));
    const [exitCode] = (await once(engine, 'close')) as [number | null];
    const value = exitCode === 0 ? FreshStart.safeParse(json(printed)).data : undefined;
    if (!value) return { ok: false, problem: startProblem(exitCode, this.home.folder) ?? didNotStart(this.home) };
    this.madeFresh.dispatchEvent(new Event('done'));
    return { ok: true, value };
  }

  close() {
    this.endSignIn();
    this.stopped.abort();
    this.socket?.destroy();
  }

  private async keepConnected() {
    while (!this.stopped.signal.aborted) {
      let problem: Problem | null = null;
      try {
        const socket = await connectOrStart(this.home);
        if (this.stopped.signal.aborted) {
          socket.destroy();
          return;
        }
        await this.follow(socket);
      } catch (error) {
        problem = toProblem(error);
      }
      this.tell({ type: 'offline', problem });
      if (problem?.code === 'data-damaged') await this.userChose();
      else await sleep(problem && problem.code !== 'offline' ? RETRY_KNOWN_AFTER : RETRY_AFTER);
    }
  }

  /** Until there is a fresh database, or this window is gone. */
  private userChose() {
    return new Promise<void>((resolve) => {
      this.madeFresh.addEventListener('done', () => resolve(), { once: true });
      this.stopped.signal.addEventListener('abort', () => resolve(), { once: true });
      if (this.stopped.signal.aborted) resolve();
    });
  }

  /** Passes messages on until the connection ends. */
  private follow(socket: Socket): Promise<void> {
    return new Promise((resolve) => {
      this.socket = socket;
      socket.setEncoding('utf8');
      const life = watch(this.home, () => socket.write('{"type":"ping"}\n'), (isStuck) => {
        this.isStuck = isStuck;
        this.tell({ type: 'stuck', problem: isStuck ? HANGS : null });
      });
      const giveUp = () => socket.destroy(); // Then it connects again and gets a snapshot.
      socket.on('data', life.sign);
      socket.on('data', readLines((line) => {
        const said = read(line);
        const message = said && this.bare ? withoutOutside(said, this.bare) : said;
        if (!message) giveUp();
        else if (message.type !== 'pong' && !this.isForApp(message)) this.tell(message);
        if (message?.type === 'welcome' && message.snapshot && !this.stopped.signal.aborted) this.browser.onProjects(message.snapshot.projects.map(({ id }) => id));
      }, LONGEST_MESSAGE, giveUp));
      socket.on('error', () => {}); // A close always follows.
      socket.on('close', () => {
        life.stop();
        this.isStuck = false;
        this.socket = null;
        this.isWorking = false;
        this.isKnown = false;
        this.endSignIn(); // The engine ends it too.
        this.browser.onLeft();
        this.forgetAsked();
        resolve();
      });
      socket.write(`${this.home.key}\n`);
      this.tell({ type: 'open' });
    });
  }

  private forgetAsked() {
    const gone = new ProblemError('offline', 'The connection with Puffin’s engine was lost.', 'Try again in a moment.');
    for (const { reject } of [...this.asked.values()]) reject(gone);
    for (const { ended } of [...this.followed.values()]) ended(gone.problem);
    this.asked.clear();
    this.followed.clear();
  }

  /** The app follows what agents want from the browser, on the connection of the window. */
  private isForApp(message: EngineMessage): boolean {
    if (message.type === 'welcome') {
      this.isKnown = true;
      this.request('leaveOutPlugins', { isOut: this.bare !== null }); // Agents get nothing of them either.
      for (const open of [this.openKeys(), this.openAccounts()]) void open.catch(() => {}); // The next connection tries again.
      void this.watch({ pluginId: STUDIO, topic: 'work', params: {} }, (value) => {
        const job = StudioJob.safeParse(value).data;
        if (job && !this.stopped.signal.aborted) this.onTry(job, (id, did) => void this.ask('callPlugin', { pluginId: STUDIO, name: 'did', params: { id, did } }).catch(() => {}));
      }, () => {}).catch(() => {});
      for (const one of message.snapshot?.plugins ?? []) this.onPlugin(one.id, one.isOn ? (one.outside?.hash ?? null) : null); // It can have changed while nobody was connected.
    }
    if (message.type === 'change' && message.change.type === 'plugin') this.onPlugin(message.change.plugin.id, message.change.plugin.isOn ? (message.change.plugin.outside?.hash ?? null) : null);
    if (message.type === 'change' && message.change.type === 'plugin' && message.change.plugin.id === this.signingIn?.pluginId && message.change.plugin.outside?.accounts[this.signingIn.accountId]?.state !== 'signing-in') this.endSignIn();
    if (message.type === 'change' && message.change.type === 'plugin-removed') this.onPlugin(message.change.pluginId, null);
    if (message.type === 'change' && message.change.type === 'chat-removed') this.browser.onGone(message.change.chatId);
    if (message.type === 'change' && message.change.type === 'plugin' && message.change.plugin.id === 'browser' && !message.change.plugin.isOn) this.browser.onGone(null);
    if (message.type === 'plugin' || message.type === 'plugin-ended') {
      const one = this.followed.get(message.watchId);
      if (message.type === 'plugin') one?.send(message.value);
      else if (this.followed.delete(message.watchId)) one!.ended(message.problem);
      if (one || message.watchId.startsWith('app:') && message.watchId !== WORK) return true;
    }
    const isOn = message.type === 'welcome' || (message.type === 'change' && message.change.type === 'plugin' && message.change.plugin.id === 'browser' && message.change.plugin.isOn);
    if (isOn && !this.isWorking) {
      this.isWorking = true;
      this.watching = this.request('watchPlugin', { watchId: WORK, pluginId: 'browser', topic: 'work', params: {} });
    }
    if (message.type === 'plugin' && message.watchId === WORK) {
      const work = PageWork.safeParse(message.value).data;
      if (work && !this.stopped.signal.aborted) this.browser.onWork(work, (id, did) => this.request('callPlugin', { pluginId: 'browser', name: 'did', params: { id, did } }));
      return true;
    }
    if (message.type === 'plugin-ended' && message.watchId === WORK) {
      this.isWorking = false;
      this.browser.onLeft();
      return true;
    }
    if (message.type !== 'reply' || message.id >= 0) return false;
    const asked = this.asked.get(message.id);
    if (asked) {
      this.asked.delete(message.id);
      if (message.reply.ok) asked.resolve(message.reply.value as never);
      else asked.reject(new ProblemError(message.reply.problem.code, message.reply.problem.message, message.reply.problem.fix));
    }
    if (message.id === this.watching && !message.reply.ok) this.isWorking = false; // The plugin is off.
    return true;
  }

  /** Encrypts it together with what it is for. The engine keeps that, and has the key itself in memory. */
  async putKey({ pluginId, keyId, hash, key }: { pluginId: string; keyId: string; hash: string; key: string }) {
    const good = PluginKey.safeParse(key);
    if (!good.success) throw new ProblemError('invalid', good.error.issues[0]!.message);
    const { binding } = await this.ask('bindPluginKey', { pluginId, keyId, hash });
    const sealed = await this.safe.seal(JSON.stringify({ binding, key })).catch(() => {
      throw new ProblemError('no-access', 'The keychain of this Mac did not open. Nothing was saved.', 'Unlock it, then try again.');
    });
    await this.ask('putPluginKey', { pluginId, keyId, binding, key, sealed });
  }

  /** An engine that just started cannot open them itself. Without a key nothing asks the system for anything. */
  private async openKeys() {
    const { keys } = await this.ask('closedPluginKeys', {});
    if (!keys.length) return;
    const opened = await Promise.all(keys.map(async (one) => ({ ...one, text: await this.safe.open(one.sealed).catch(() => null) })));
    await this.ask('openPluginKeys', { keys: opened });
  }

  /** The same for the keys with which the engine encrypts the tokens of accounts. */
  private async openAccounts() {
    const { accounts } = await this.ask('closedPluginAccounts', {});
    if (!accounts.length) return;
    const opened = await Promise.all(accounts.map(async (one) => ({ ...one, text: await this.safe.open(one.sealed).catch(() => null) })));
    await this.ask('openPluginAccounts', { accounts: opened });
  }

  private signingIn: { pluginId: string; accountId: string; signInId: string; sealed: string; port: Loopback } | null = null;

  /** Opens the browser where the user signs in, and waits for it on a port of this computer. Resolves when the browser is open. */
  async signIn({ pluginId, accountId, hash }: { pluginId: string; accountId: string; hash: string }) {
    if (this.signingIn) throw new ProblemError('busy', 'You are signing in somewhere else already.', 'Finish or cancel that first.');
    // It listens before anybody knows of the port.
    const port = await listenFor((address) => this.cameBack(address)).catch(() => {
      throw new ProblemError('command-failed', 'Puffin found no free port on this computer for the browser to come back to.', 'Try it again.');
    });
    let signInId: string | null = null;
    try {
      const begun = await this.ask('beginPluginSignIn', { pluginId, accountId, hash, port: port.port });
      ({ signInId } = begun);
      const sealed = await this.safe.seal(begun.toSeal).catch(() => {
        throw new ProblemError('no-access', 'The keychain of this Mac did not open, so Puffin cannot keep a sign-in.', 'Unlock it, then try again.');
      });
      this.signingIn = { pluginId, accountId, signInId, sealed, port };
      await this.openOutside(begun.address).catch(() => {
        throw new ProblemError('command-failed', 'Your browser did not open.', 'Choose a browser in the settings of your system, then try again.');
      });
    } catch (error) {
      this.signingIn = null;
      port.close();
      if (signInId !== null) await this.ask('cancelPluginSignIn', { signInId }).catch(() => {});
      throw error;
    }
  }

  /** Where the browser ended, from the port or pasted by the user. False when that is not the answer. */
  async cameBack(address: string): Promise<boolean> {
    const { signingIn: one } = this;
    if (!one) return false;
    const { isIt } = await this.ask('answerPluginSignIn', { signInId: one.signInId, address, sealed: one.sealed });
    return isIt; // Then the engine says that it is over, and the port closes. The page of the browser gets its answer first.
  }

  async cancelSignIn() {
    const { signingIn: one } = this;
    if (!one) return;
    this.endSignIn();
    await this.ask('cancelPluginSignIn', { signInId: one.signInId }).catch(() => {}); // Without a connection it is over too.
  }

  private endSignIn() {
    const { signingIn: one } = this;
    this.signingIn = null;
    if (one) setTimeout(() => one.port.close(), LAST_ANSWER).unref();
  }

  private watching = 0;
  /** It said welcome, so it answers. */
  private isKnown = false;

  private request<M extends Asked>(method: M, params: Params<M>): number {
    const id = --this.count;
    this.send({ type: 'request', id, method, params });
    return id;
  }

  private tell(event: LinkEvent) {
    if (!this.stopped.signal.aborted && !this.window.isDestroyed()) this.window.send('engine:event', this.connection, event);
  }
}

const HANGS: Problem = {
  code: 'engine-hangs',
  message: 'The engine does not answer.',
  fix: 'Wait a moment, or restart it. Agents that are working then stop, and you can continue them.',
};

/** Null when it is not a message of the engine. */
const read = (line: string): EngineMessage | null => EngineMessage.safeParse(json(line)).data ?? null;

function json(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** The engine that this app started last. */
let started: ChildProcess | null = null;

async function connectOrStart(home: Home): Promise<Socket> {
  const running = await tryConnect(home.socketPath);
  if (running) return running;

  // A page that reloads while the engine is starting waits for that one.
  const isStarting = started !== null && started.exitCode === null && started.signalCode === null;
  const engine = isStarting ? started! : (started = startEngine(home));
  const deadline = Date.now() + START_TIME;
  while (Date.now() < deadline && engine.exitCode === null && engine.signalCode === null) {
    await sleep(50);
    const socket = await tryConnect(home.socketPath);
    if (socket) return socket;
  }
  const { code, message, fix } = startProblem(engine.exitCode, home.folder) ?? didNotStart(home);
  throw new ProblemError(code, message, fix);
}

const didNotStart = (home: Home): Problem => ({
  code: 'offline',
  message: 'The engine did not start.',
  fix: `Puffin keeps trying. The reason is at the end of ${join(home.folder, 'engine.log')}.`,
});

function tryConnect(path: string): Promise<Socket | null> {
  return new Promise((resolve) => {
    const socket = connect(path);
    socket.once('connect', () => resolve(socket));
    socket.once('error', () => resolve(null));
  });
}

/** The engine is a process of its own, so that agents go on when the app quits. */
function startEngine({ folder, socketPath, agent }: Home, task?: 'start-fresh') {
  const log = openSync(join(folder, 'engine.log'), 'a', 0o600);
  const script = join(import.meta.dirname, 'engine.js');
  const engine = spawn(process.execPath, [script, folder, socketPath, agent, ...(task ? [task] : [])], {
    cwd: folder,
    detached: true,
    stdio: ['ignore', task ? 'pipe' : log, log],
    env: { ...withoutNodeSettings(process.env), ELECTRON_RUN_AS_NODE: '1' },
  });
  closeSync(log);
  engine.on('error', (error) => console.error(error));
  engine.unref();
  return engine;
}
