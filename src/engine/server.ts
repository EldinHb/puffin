import { timingSafeEqual } from 'node:crypto';
import { rmSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { explained } from '../system/problems.ts';
import { disk } from '../platform/index.ts';
import { logFault } from './log.ts';
import type { Watches } from './plugins.ts';
import { mayFromAfar } from './remote/allowed.ts';
import {
  Hello,
  Ping,
  ProblemError,
  PROTOCOL_VERSION,
  readLines,
  Request,
  requests,
  toProblem,
  type EngineMessage,
  type Method,
  type NumberedChange,
  type Params,
  type Problem,
  type Result,
  type Snapshot,
} from '../protocol/index.ts';

/** More than anyone writes in one message, in characters. */
export const LONGEST_REQUEST = 32 * 1024 * 1024; // A file that was pasted has no path, and is in it.
/** A window that lets this much wait does not read any more, in bytes. It can come back and catch up. */
const MOST_WAITING = 32 * 1024 * 1024;
const HELLO_TIME = 5000;
/** Of windows on this computer. Those from afar have a limit of their own, so that they never lock these out. */
const MOST_CONNECTIONS = 20;

export type Handlers = {
  [M in Method]: (params: Params<M>, window: Window) => Result<M> | Promise<Result<M>>;
};

/** One connection. */
export interface Window {
  send: (message: EngineMessage) => void;
  /** What it follows of plugins. Ended with the connection. */
  watches: Watches;
  /** Null for a window on this computer. */
  afar: Afar | null;
  /** Once the connection is over. */
  onClosed: (then: () => void) => void;
}

/** What carries the messages of one connection: a socket on this computer, or a WebSocket from afar. */
export interface Line {
  isOpen(): boolean;
  /** One whole message. */
  write(text: string): void;
  /** How much of that the other side did not take yet, in bytes. */
  waiting(): number;
  /** Closes when what was written has gone. */
  end(): void;
  /** Closes at once. */
  destroy(): void;
}

/** Who signed in from afar, before the connection began. */
export interface Afar {
  /** A page is loaded from this engine, so it has to be of the same build. Any other client only has to speak the same protocol. */
  isPage: boolean;
  deviceId: string;
}

/** The engine's side of a line. */
export interface Carried {
  /** One whole message came. */
  receive: (text: string) => void;
  /** The line is closed, by whichever side. */
  closed: () => void;
  /** Says why, and closes. Nothing that still comes from the other side counts. */
  refuse: (problem: Problem) => void;
}

interface Connection {
  line: Line;
  window: Window;
  /** It gave the key, or signed in. */
  isKnown: boolean;
  isRefused: boolean;
}

export interface ServerOptions {
  socketPath: string;
  /** The first line of every connection. Only who can read the data folder knows it. */
  key: string;
  build: string;
  handlers: Handlers;
  snapshot: () => Snapshot;
  lastSeq: () => number;
  /** Null when they are not all there any more. */
  changesSince: (seq: number) => NumberedChange[] | null;
  /** A window connected. `send` is to this window alone. */
  onConnected: (send: (message: EngineMessage) => void) => void;
  /** An app of another version wants this engine to make room. */
  onReplaced: () => void;
  onDamaged: () => void;
}

/** Talks to the windows: the key and hello first, then requests one way and changes the other. Who comes from afar signed in before, and gives no key. */
export class EngineServer {
  private readonly server: Server;
  private readonly connections = new Set<Connection>();
  /** Those that said hello and follow the changes. */
  private readonly followers = new Set<Connection>();

  constructor(private readonly options: ServerOptions) {
    this.server = createServer((socket) => this.acceptSocket(socket));
    this.server.maxConnections = MOST_CONNECTIONS;
  }

  listen(): Promise<void> {
    // What is left of an engine that crashed. No engine is alive here: main.ts holds the lock.
    rmSync(this.options.socketPath, { force: true });
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(this.options.socketPath, () => {
        disk.setRights(this.options.socketPath, 0o600);
        resolve();
      });
    });
  }

  close() {
    this.server.close();
    for (const { line } of this.connections) line.destroy();
  }

  hasWindows(): boolean {
    return this.followers.size > 0;
  }

  broadcast({ seq, change }: NumberedChange) {
    for (const { window } of this.followers) window.send({ type: 'change', seq, change });
  }

  /** To all windows, not numbered and not kept. */
  tell(message: Extract<EngineMessage, { type: 'branches' | 'plugin-asks' | 'holdups' }>) {
    for (const { window } of this.followers) window.send(message);
  }

  private acceptSocket(socket: Socket) {
    const { receive, closed } = this.accept({
      isOpen: () => socket.writable,
      write: (text) => void socket.write(`${text}\n`),
      waiting: () => socket.writableLength,
      end: () => void socket.end(),
      destroy: () => void socket.destroy(),
    });
    socket.setEncoding('utf8');
    socket.on('data', readLines((line) => !socket.destroyed && receive(line), LONGEST_REQUEST, () => socket.destroy()));
    socket.on('error', () => {}); // A close always follows.
    socket.on('close', closed);
  }

  /** `afar` is for who signed in already. A line that says no hello in time is closed. */
  accept(line: Line, afar: Afar | null = null): Carried {
    const watches: Watches = new Map();
    const closing: (() => void)[] = [];
    const connection: Connection = { line, window: { send: (message) => send(line, message), watches, afar, onClosed: (then) => void closing.push(then) }, isKnown: afar !== null, isRefused: false };
    this.connections.add(connection);
    const timer = setTimeout(() => {
      if (!this.followers.has(connection)) line.destroy();
    }, HELLO_TIME);
    const forget = () => {
      clearTimeout(timer);
      this.connections.delete(connection);
      this.followers.delete(connection);
      for (const end of [...watches.values(), ...closing.splice(0)]) end();
    };
    return {
      receive: (text) => {
        if (!connection.isRefused) this.receive(connection, text);
      },
      closed: forget,
      refuse: (problem) => {
        this.refuse(connection, problem);
        forget();
      },
    };
  }

  private receive(connection: Connection, text: string) {
    const { line, window } = connection;
    if (!connection.isKnown) {
      if (isSame(text, this.options.key)) connection.isKnown = true;
      else line.destroy();
      return;
    }
    let message: unknown;
    try {
      message = JSON.parse(text);
    } catch {
      line.destroy();
      return;
    }
    if (Ping.safeParse(message).success) window.send({ type: 'pong' });
    else if (this.followers.has(connection)) void this.answer(connection, message);
    else this.welcome(connection, message);
  }

  private refuse(connection: Connection, problem: Problem) {
    connection.isRefused = true;
    connection.window.send({ type: 'refused', problem });
    connection.line.end();
  }

  private welcome(connection: Connection, message: unknown) {
    const { line, window } = connection;
    const { afar } = window;
    const hello = Hello.safeParse(message);
    if (!hello.success) {
      line.destroy();
      return;
    }
    const { protocol, build, since } = hello.data;
    if (protocol !== PROTOCOL_VERSION || (build !== this.options.build && (!afar || afar.isPage))) {
      this.refuse(connection, (!afar ? REPLACED : afar.isPage ? OLD_PAGE : OTHER_VERSION).problem);
      if (!afar) this.options.onReplaced(); // Nobody from afar can end this engine.
      return;
    }
    const seq = this.options.lastSeq();
    const changes = since === null ? null : this.options.changesSince(since);
    window.send({ type: 'welcome', seq, snapshot: changes ? null : this.options.snapshot() });
    for (const change of changes ?? []) window.send({ type: 'change', ...change });
    this.followers.add(connection);
    this.options.onConnected(window.send);
  }

  private async answer(connection: Connection, message: unknown) {
    const { line, window } = connection;
    const request = Request.safeParse(message);
    if (!request.success) {
      line.destroy();
      return;
    }
    const { id, method, params } = request.data;
    try {
      const value = await this.handle(connection, method, params);
      window.send({ type: 'reply', id, reply: { ok: true, value } });
    } catch (error) {
      const problem = toProblem(explained(error));
      if (!(error instanceof ProblemError)) logFault(Object.hasOwn(requests, method) ? method : 'an unknown request', error);
      window.send({ type: 'reply', id, reply: { ok: false, problem } });
      if (problem.code === 'data-damaged') this.options.onDamaged();
    }
  }

  private handle({ window }: Connection, name: string, params: unknown): unknown {
    if (!Object.hasOwn(requests, name)) throw new ProblemError('invalid', `The engine does not know “${name}”.`);
    const method = name as Method;
    const checked = requests[method].params.safeParse(params);
    if (!checked.success) throw new ProblemError('invalid', checked.error.issues[0]!.message);
    if (window.afar && !mayFromAfar(method, checked.data)) throw new ProblemError('only-there', 'Only Puffin on the computer itself can do this.');
    const handler = this.options.handlers[method] as (
      params: unknown,
      window: Window,
    ) => unknown;
    return handler(checked.data, window);
  }
}

const REPLACED = new ProblemError('engine-replaced', 'An earlier version is finishing its work.', 'Puffin goes on by itself after that.');
const OLD_PAGE = new ProblemError('page-outdated', 'This page is from another version of Puffin.', 'Load it again.');
const OTHER_VERSION = new ProblemError('other-version', 'Puffin here and Puffin on the other computer are not the same version.', 'Install the newest version on both.');

function isSame(given: string, key: string) {
  const [a, b] = [Buffer.from(given), Buffer.from(key)];
  return a.length === b.length && timingSafeEqual(a, b);
}

function send(line: Line, message: EngineMessage) {
  if (line.waiting() > MOST_WAITING) line.destroy();
  if (line.isOpen()) line.write(JSON.stringify(message));
}
