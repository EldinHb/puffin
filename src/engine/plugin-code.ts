import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { processes, sandbox } from '../platform/index.ts';
import { PRODUCT, ProblemError, toProblem, visible, type Done, type From, type Manifest, type PluginTool, type Shown } from '../protocol/index.ts';
import { recordOne, spawnRecorded } from './leftovers.ts';
import { logFault } from './log.ts';
import { realPath } from './paths.ts';
import { INSIDE } from './plugin-inside.ts';
import type { Watches } from './plugins.ts';
import type { Store } from './store.ts';

// Code of plugins from outside that has no screen. For each project in which it is needed it has a process of its own,
// sealed off by the sandbox of the system and by Node. It can only write lines to the engine, and those are questions like
// those of a panel, with the same rights.

/** In milliseconds, and changed by tests. */
export const TIMES = { start: 10_000, call: 30_000, /** A call that waits for Puffin itself, such as for a command. */ waiting: 11 * 60_000, quiet: 5 * 60_000, look: 5000, busy: 60_000, again: 5000 };
/** In kilobytes, with Node itself, which is about 70 MB. The plugin has 128 MB for its own values. */
const MOST_MEMORY = 350_000;
/** The part of a processor that counts as all of it. */
const FULL = 0.9;
/** In characters, of one line. */
const MOST_LINE = 2_500_000;
/** In bytes, that wait until it reads them. */
const MOST_UNREAD = 30_000_000;
const MOST_CALLS = 50;
const MOST_FETCHING = 4;
const MOST_FOLLOWED = 50;
const A_SECOND = 200;
const MOST_SHOWN = 200;
/** What is told of a plugin at once, in milliseconds. */
const TOGETHER = 100;

const id = z.number().int();
const Said = z.union([
  z.strictObject({ ready: z.literal(true) }),
  z.strictObject({ fault: z.string() }),
  z.strictObject({ id, call: z.tuple([z.string(), z.string(), z.unknown()]) }),
  z.strictObject({ id, watch: z.tuple([z.string(), z.string(), z.unknown()]) }),
  z.strictObject({ unwatch: id }),
  z.strictObject({ done: id, value: z.unknown() }),
  z.strictObject({ done: id, problem: z.string() }),
]);

/**
 * What the code of a tool can do: "reads" nothing but look at what the user agreed to, and `fetches` nothing but ask with that one
 * account or key. Null is all rights of the plugin.
 */
export type Bounds = 'reads' | { fetches: string } | null;
export const boundsOf = ({ onlyReads, fetches }: PluginTool): Bounds => (onlyReads ? 'reads' : fetches === undefined ? null : { fetches });

/** Something that the user did or allowed, during which code may send with an account or key of theirs. */
export interface Sender {
  by: Done['by'];
  /** In a sentence, for the record of what was done. */
  why: string;
  chatId: string | null;
  /** Aborts when it is over before the code is. */
  signal?: AbortSignal;
}

/** What the rest of the engine does for it. */
export interface Around {
  /** Those that are on. */
  plugins(): { manifest: Manifest; hash: string }[];
  /** Its files, checked again. */
  files(id: string, hash: string): Promise<Map<string, Buffer>>;
  /** Without a sender it sends nothing in the name of the user. */
  call(from: From, id: string, name: string, params: unknown, bounds: Bounds, sender: Sender | null): Promise<unknown>;
  watch(from: From, watches: Watches, watchId: string, what: { pluginId: string; topic: string; params: unknown }, send: (value: unknown) => void, ended: (error: unknown) => void): Promise<void>;
  /** It ended and should not have. */
  failed(id: string, hash: string, message: string): Promise<void>;
  /** What it shows is different. */
  changed(id: string): void;
}

/** One process. */
class Code {
  readonly ready: Promise<void>;
  readonly watches: Watches = new Map();
  usedAt = Date.now();
  /** Of its processor time and the clock, both in milliseconds. */
  readonly looks: { used: number; at: number }[] = [];
  readonly shown = new Map<string, Shown>();
  private readonly child: ReturnType<typeof spawnRecorded>;
  private record!: ReturnType<typeof recordOne>;
  /** When its process is no more, which is a moment after it was ended. */
  readonly gone: Promise<void>;
  private readonly asked = new Map<number, { resolve: (value: unknown) => void; reject: (error: unknown) => void }>();
  private isReady!: { resolve: () => void; reject: (error: unknown) => void };
  private count = 0;
  private calls = 0;
  private hasEnded = false;
  private left = A_SECOND;
  /** What goes on in it that the user did or allowed, the last one at the end. */
  private readonly senders = new Set<Sender>();

  constructor(
    store: Store,
    readonly from: From,
    readonly bounds: Bounds,
    private readonly manifest: Manifest,
    files: Map<string, Buffer>,
    private readonly around: Around,
    /** With why, when it should not have. */
    private readonly onEnd: (message: string | null) => void,
  ) {
    const program = realPath(process.execPath);
    this.ready = new Promise((resolve, reject) => (this.isReady = { resolve, reject }));
    this.ready.catch(() => {});
    this.child = spawnRecorded(...sandbox.sealed(program, ['--permission', '--allow-worker', '--max-old-space-size=128', '-e', INSIDE]), { cwd: '/', env: { ELECTRON_RUN_AS_NODE: '1' } }, (pid) => (this.record = recordOne(store, pid)));
    this.gone = new Promise((resolve) => {
      this.child.once('exit', () => {
        this.end(`Its code stopped by itself.`);
        this.record.forget();
        resolve();
      });
      this.child.once('error', (error) => {
        logFault(`starting the code of ${manifest.id}`, error);
        this.end('Its code could not be started.');
        resolve();
      });
    });
    this.child.stdin.on('error', () => {}); // It ended; that is said by "exit".
    let rest = '';
    this.child.stdout.setEncoding('utf8').on('data', (text: string) => {
      const lines = (rest + text).split('\n');
      rest = lines.pop()!;
      if (rest.length > MOST_LINE) return this.end('It said too much at once.');
      for (const line of lines) this.hear(line);
    });
    const late = setTimeout(() => this.end(`Its code did not start in ${TIMES.start / 1000} seconds.`), TIMES.start);
    void this.ready.then(() => this.record.again()).catch(() => {}).finally(() => clearTimeout(late));
    const code = [...files].filter(([path]) => /\.(m?js|json)$/.test(path)).map(([path, text]) => [path, text.toString()]);
    this.say({ files: Object.fromEntries(code) as unknown, main: manifest.code });
  }

  get pid() {
    return this.child.pid;
  }

  get isBusy() {
    return this.asked.size > 0 || this.calls > 0;
  }

  /** Each second: how much it may ask now. */
  mayAskAgain() {
    this.left = A_SECOND;
    if (this.child.stdout.isPaused()) this.child.stdout.resume();
  }

  /** Has it do something that it offers with `puffin.on`. */
  async do(name: string, params: unknown, sender: Sender | null): Promise<unknown> {
    this.usedAt = Date.now();
    await this.ready;
    if (this.hasEnded) throw this.over();
    const id = ++this.count;
    const { promise, resolve, reject } = Promise.withResolvers<unknown>();
    this.asked.set(id, { resolve, reject });
    const own = sender && { ...sender }; // Two can be the same.
    if (own) this.senders.add(own);
    this.say({ do: id, name, params });
    const began = Date.now();
    let late = setTimeout(function check(this: Code) {
      // Then it is Puffin that takes long.
      if (this.calls > 0 && Date.now() - began < TIMES.waiting) late = setTimeout(check.bind(this), TIMES.look);
      else this.end('Its code did not answer in time.');
    }.bind(this), TIMES.call);
    try {
      return await promise;
    } finally {
      clearTimeout(late);
      if (own) this.senders.delete(own);
      this.asked.delete(id);
      this.usedAt = Date.now();
    }
  }

  /** At once, whatever it is doing. Without a message it was meant to. */
  end(message: string | null) {
    if (this.hasEnded) return;
    this.hasEnded = true;
    this.child.stdout.removeAllListeners('data').resume();
    processes.endNow(this.child);
    for (const stop of [...this.watches.values()]) stop();
    this.isReady.reject(this.over(message));
    for (const { reject } of this.asked.values()) reject(this.over(message));
    this.onEnd(message);
  }

  async stop() {
    this.end(null);
    await this.gone;
  }

  private over(message: string | null = null) {
    return message === null ? new ProblemError('plugin-off', `${this.manifest.name} was stopped.`) : new ProblemError('command-failed', `${this.manifest.name} did not work. ${message}`, 'Try it again, or look for an update.');
  }

  private say(message: object) {
    if (this.hasEnded) return;
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
    if (this.child.stdin.writableLength > MOST_UNREAD) this.end('Its code did not listen any more.');
  }

  private hear(line: string) {
    if (this.hasEnded) return;
    let said: z.infer<typeof Said>;
    try {
      said = Said.parse(JSON.parse(line));
    } catch {
      return this.end(`It said something that ${PRODUCT} does not know.`);
    }
    if (--this.left <= 0) this.child.stdout.pause(); // Until the next second. What it says meanwhile waits in its own process.
    if ('ready' in said) this.isReady.resolve();
    else if ('fault' in said) this.end(`There is an error in its code: ${visible(said.fault).slice(0, 300)}`);
    else if ('unwatch' in said) this.watches.get(String(said.unwatch))?.();
    else if ('call' in said) void this.answer(said.id, () => this.around.call(this.from, ...said.call, this.bounds, [...this.senders].findLast(({ signal }) => !signal?.aborted) ?? null));
    else if ('watch' in said) void this.follow(said.id, said.watch);
    else if ('problem' in said) this.asked.get(said.done)?.reject(new ProblemError('command-failed', `${this.manifest.name}: ${visible(said.problem).slice(0, 300) || 'This did not work.'}`));
    else this.asked.get(said.done)?.resolve(said.value);
  }

  private async answer(id: number, work: () => Promise<unknown>) {
    let reply: object;
    this.calls++;
    try {
      if (this.calls > MOST_CALLS) throw new ProblemError('busy', 'This plugin asks too much at once.', 'Its author has to repair this.');
      reply = { ok: true, value: await work() };
    } catch (error) {
      reply = { ok: false, problem: toProblem(error) };
    } finally {
      this.calls--;
    }
    this.say({ to: id, reply });
  }

  private async follow(id: number, [pluginId, topic, params]: [string, string, unknown]) {
    const over = (error: unknown) => this.say({ over: id, problem: toProblem(error) });
    if (this.watches.size >= MOST_FOLLOWED) return over(new ProblemError('busy', 'This plugin follows too much at once.', 'Its author has to repair this.'));
    if (this.bounds !== null && this.bounds !== 'reads') return over(new ProblemError('no-access', 'A tool that only fetches cannot follow anything.', 'Its author has to repair this.'));
    try {
      await this.around.watch(this.from, this.watches, String(id), { pluginId, topic, params }, (is) => this.say({ value: id, is }), over);
      if (this.hasEnded) this.watches.get(String(id))?.();
    } catch (error) {
      over(error);
    }
  }
}

/** The code of all plugins: starts it where it is needed, looks after it, and holds what it shows. */
export class PluginCodes {
  private readonly running = new Map<string, Promise<Code>>();
  private readonly now = new Map<string, Code>();
  /** Their processes, also those that were ended and are not gone yet. */
  private readonly alive = new Set<Code>();
  /** The projects on the screen, by window. */
  private readonly inView = new Map<Watches, string[]>();
  private readonly telling = new Map<string, NodeJS.Timeout>();
  /** After something went wrong it waits a moment, in milliseconds. */
  private readonly notBefore = new Map<string, number>();
  /** How many tools that fetch are at it, by plugin. Each has a process. */
  private readonly fetching = new Map<string, number>();
  private readonly clocks: NodeJS.Timeout[];

  constructor(private readonly store: Store, private readonly around: Around) {
    this.clocks = [
      setInterval(() => void this.lookAfter().catch((error: unknown) => logFault('looking after plugins', error)), TIMES.look),
      setInterval(() => {
        for (const one of this.now.values()) one.mayAskAgain();
      }, 1000),
    ];
    for (const one of this.clocks) one.unref();
  }

  /** What this window shows now. It ends with the connection. */
  showAt(watches: Watches, projectIds: string[]) {
    this.inView.set(watches, projectIds);
    watches.set(IN_VIEW, () => {
      watches.delete(IN_VIEW);
      this.inView.delete(watches);
    });
    this.look();
  }

  /** Starts what has something to show in a project that is on the screen. */
  look() {
    const projects = new Set([...this.inView.values()].flat().filter((id) => this.store.project(id)));
    for (const { manifest, hash } of this.around.plugins()) {
      if (manifest.slots.length && manifest.code) for (const projectId of projects) if ((this.notBefore.get(keyOf(manifest.id, projectId)) ?? 0) <= Date.now()) this.start({ pluginId: manifest.id, hash, projectId, chatId: null }).catch(() => {}); // Said by `failed`.
    }
  }

  /**
   * With bounds it is a process of its own, for a tool of agents that only reads or fetches. What such a tool gets cannot reach the
   * other process, which could send it later.
   */
  async do(from: From, name: string, params: unknown, bounds: Bounds = null, sender: Sender | null = null): Promise<unknown> {
    const at = { ...from, chatId: null };
    if (bounds === null || bounds === 'reads') return (await this.start(at, bounds)).do(name, params, bounds ? null : sender);
    const now = this.fetching.get(from.pluginId) ?? 0;
    if (now >= MOST_FETCHING) throw new ProblemError('busy', `Its tools look up ${MOST_FETCHING} things already.`, 'Try it again when those are done.');
    this.fetching.set(from.pluginId, now + 1);
    try {
      // One for each call: what it got is gone with it, and nothing is there for a next one.
      const code = await this.start(at, bounds);
      try {
        return await code.do(name, params, null);
      } finally {
        await code.stop();
      }
    } finally {
      this.fetching.set(from.pluginId, this.fetching.get(from.pluginId)! - 1);
    }
  }

  /** Fills a slot, or empties it. */
  show(from: From, { slot, chatId, value }: { slot: string; chatId: string | null; value: Pick<Shown, 'text' | 'icon' | 'tone'> | null }) {
    const code = this.now.get(keyOf(from.pluginId, from.projectId));
    if (!code || from.projectId === null) return;
    const key = JSON.stringify([slot, chatId]);
    if (value === null) code.shown.delete(key);
    else if (!code.shown.has(key) && code.shown.size >= MOST_SHOWN) throw new ProblemError('busy', `A plugin can show ${MOST_SHOWN} things at once in a project.`, 'Let it empty some first.');
    else code.shown.set(key, { slot, projectId: from.projectId, chatId, ...value });
    this.tell(from.pluginId);
  }

  shownBy(id: string): Shown[] {
    return [...this.now.values()].filter(({ from }) => from.pluginId === id).flatMap(({ shown }) => [...shown.values()]);
  }

  /** Of this plugin, at once and everywhere. */
  async stop(id: string) {
    const all = [...this.running].filter(([key]) => key.startsWith(keyOf(id, '')));
    for (const [key] of all) this.running.delete(key);
    await Promise.all(all.map(([, one]) => one.then((code) => code.stop(), () => {})));
    await Promise.all([...this.alive].filter(({ from }) => from.pluginId === id).map(({ gone }) => gone));
    for (const key of this.notBefore.keys()) if (key.startsWith(keyOf(id, ''))) this.notBefore.delete(key);
  }

  /** The engine can be gone right after this call, and code in an endless loop never sees that. So each ends before anything waits. */
  async close() {
    for (const one of this.clocks) clearInterval(one);
    this.inView.clear();
    for (const code of this.alive) code.end(null);
    await Promise.all(this.around.plugins().map(({ manifest: { id } }) => this.stop(id)));
    await Promise.all([...this.alive].map((code) => code.stop()));
  }

  private start(from: From, bounds: Bounds = null): Promise<Code> {
    const key = keyOf(from.pluginId, from.projectId) + (bounds === null ? '' : bounds === 'reads' ? SEALED : `|${randomUUID()}`);
    const known = this.running.get(key);
    if (known) return known;
    const making: Promise<Code> = this.make(key, from, bounds, () => this.running.get(key) === making);
    this.running.set(key, making);
    making.catch(() => {
      if (this.running.get(key) === making) this.running.delete(key);
    });
    return making;
  }

  private async make(key: string, from: From, bounds: Bounds, isWanted: () => boolean): Promise<Code> {
    const { pluginId, hash } = from;
    const manifest = this.around.plugins().find((one) => one.manifest.id === pluginId && one.hash === hash)?.manifest;
    if (!manifest?.code) throw new ProblemError('invalid', 'This plugin has no code that could do this.', 'Its author has to repair this.');
    const can = sandbox.can('plugins');
    if (can !== true) throw new ProblemError('invalid', can.message);
    const files = await this.around.files(pluginId, hash);
    if (!isWanted()) throw new ProblemError('plugin-off', `${manifest.name} was stopped.`);
    const code = new Code(this.store, from, bounds, manifest, files, this.around, (message) => {
      if (this.now.get(key) !== code) return;
      this.now.delete(key);
      this.running.delete(key);
      this.tell(pluginId);
      if (message === null) return;
      const until = Date.now() + TIMES.again;
      this.notBefore.set(key, until);
      setTimeout(() => {
        if (this.notBefore.get(key) === until) this.notBefore.delete(key); // By the clock it can be a moment too early, and nothing looks again.
        this.look();
      }, TIMES.again).unref();
      this.around.failed(pluginId, hash, message).catch((error: unknown) => logFault('turning a plugin off', error));
    });
    this.now.set(key, code);
    this.alive.add(code);
    void code.gone.then(() => this.alive.delete(code));
    return code;
  }

  private tell(id: string) {
    if (!this.telling.has(id)) this.telling.set(id, setTimeout(() => {
      this.telling.delete(id);
      if (this.store.isOpen) this.around.changed(id);
    }, TOGETHER));
  }

  /** What takes too much is ended, and what nobody needs goes to rest. */
  private async lookAfter() {
    const projects = new Set([...this.inView.values()].flat());
    for (const code of this.now.values()) {
      const isShown = code.bounds === null && code.from.projectId !== null && projects.has(code.from.projectId) && this.around.plugins().some(({ manifest }) => manifest.id === code.from.pluginId && manifest.slots.length > 0);
      if (!isShown && !code.isBusy && Date.now() - code.usedAt > TIMES.quiet) code.end(null);
    }
    const all = [...this.now.values()].filter(({ pid }) => pid !== undefined);
    if (!all.length) return;
    const used = await processes.useOf(all.map(({ pid }) => pid!));
    const at = Date.now();
    for (const { pid, memory, time } of used) {
      const code = all.find((one) => one.pid === pid);
      if (!code) continue;
      if (memory > MOST_MEMORY) {
        code.end('It used too much memory.');
        continue;
      }
      code.looks.push({ used: time, at });
      while (code.looks.length > 1 && at - code.looks[1]!.at >= TIMES.busy) code.looks.shift();
      const [first] = code.looks as [{ used: number; at: number }];
      if (at - first.at >= TIMES.busy && time - first.used >= FULL * (at - first.at)) code.end('It kept a whole processor busy for a minute.');
    }
  }
}

/** Not a name that a window gives. */
const IN_VIEW = '!in-view';
/** No id has this at its end. */
const SEALED = '|sealed';
const keyOf = (pluginId: string, projectId: string | null) => `${pluginId}|${projectId ?? ''}`;
