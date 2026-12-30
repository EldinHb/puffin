import { timingSafeEqual } from 'node:crypto';
import { rmSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { explained } from '../system/problems.ts';
import { disk } from '../platform/index.ts';
import { logFault } from './log.ts';
import type { Watches } from './plugins.ts';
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
  type Result,
  type Snapshot,
} from '../protocol/index.ts';

/** More than anyone writes in one message, in characters. */
const LONGEST_REQUEST = 32 * 1024 * 1024; // A file that was pasted has no path, and is in it.
/** A window that lets this much wait does not read any more, in bytes. It can come back and catch up. */
const MOST_WAITING = 32 * 1024 * 1024;
const HELLO_TIME = 5000;
const MOST_CONNECTIONS = 20;

export type Handlers = {
  [M in Method]: (params: Params<M>, window: Window) => Result<M> | Promise<Result<M>>;
};

/** One connection. */
export interface Window {
  send: (message: EngineMessage) => void;
  /** What it follows of plugins. Ended with the connection. */
  watches: Watches;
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
  /** A window connected. */
  /** `send` is to this window alone. */
  onConnected: (send: (message: EngineMessage) => void) => void;
  /** An app of another version wants this engine to make room. */
  onReplaced: () => void;
  onDamaged: () => void;
}

/** Talks to the windows over a socket: the key and hello first, then requests one way and changes the other. */
export class EngineServer {
  private readonly server: Server;
  private readonly sockets = new Map<Socket, Window>();
  /** The sockets that gave the key. */
  private readonly known = new Set<Socket>();
  /** The sockets that said hello and follow the changes. */
  private readonly followers = new Set<Socket>();

  constructor(private readonly options: ServerOptions) {
    this.server = createServer((socket) => this.accept(socket));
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
    for (const socket of this.sockets.keys()) socket.destroy();
  }

  hasWindows(): boolean {
    return this.followers.size > 0;
  }

  broadcast({ seq, change }: NumberedChange) {
    for (const socket of this.followers) send(socket, { type: 'change', seq, change });
  }

  /** To all windows, not numbered and not kept. */
  tell(message: Extract<EngineMessage, { type: 'branches' | 'plugin-asks' | 'holdups' }>) {
    for (const socket of this.followers) send(socket, message);
  }

  private accept(socket: Socket) {
    const watches: Watches = new Map();
    this.sockets.set(socket, { send: (message) => send(socket, message), watches });
    socket.setEncoding('utf8');
    socket.on('data', readLines((line) => this.receive(socket, line), LONGEST_REQUEST, () => socket.destroy()));
    const timer = setTimeout(() => {
      if (!this.followers.has(socket)) socket.destroy();
    }, HELLO_TIME);
    socket.on('error', () => {}); // A close always follows.
    socket.on('close', () => {
      clearTimeout(timer);
      this.known.delete(socket);
      this.sockets.delete(socket);
      this.followers.delete(socket);
      for (const end of [...watches.values()]) end();
    });
  }

  private receive(socket: Socket, line: string) {
    if (socket.destroyed) return;
    if (!this.known.has(socket)) {
      if (isSame(line, this.options.key)) this.known.add(socket);
      else socket.destroy();
      return;
    }
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      socket.destroy();
      return;
    }
    if (Ping.safeParse(message).success) send(socket, { type: 'pong' });
    else if (this.followers.has(socket)) void this.answer(socket, message);
    else this.welcome(socket, message);
  }

  private welcome(socket: Socket, message: unknown) {
    const hello = Hello.safeParse(message);
    if (!hello.success) {
      socket.destroy();
      return;
    }
    const { protocol, build, since } = hello.data;
    if (protocol !== PROTOCOL_VERSION || build !== this.options.build) {
      const problem = toProblem(
        new ProblemError('engine-replaced', 'An earlier version is finishing its work.', 'Puffin goes on by itself after that.'),
      );
      socket.end(`${JSON.stringify({ type: 'refused', problem } satisfies EngineMessage)}\n`);
      this.options.onReplaced();
      return;
    }
    const seq = this.options.lastSeq();
    const changes = since === null ? null : this.options.changesSince(since);
    send(socket, { type: 'welcome', seq, snapshot: changes ? null : this.options.snapshot() });
    for (const change of changes ?? []) send(socket, { type: 'change', ...change });
    this.followers.add(socket);
    this.options.onConnected((message) => send(socket, message));
  }

  private async answer(socket: Socket, message: unknown) {
    const request = Request.safeParse(message);
    if (!request.success) {
      socket.destroy();
      return;
    }
    const { id, method, params } = request.data;
    try {
      const value = await this.handle(socket, method, params);
      send(socket, { type: 'reply', id, reply: { ok: true, value } });
    } catch (error) {
      const problem = toProblem(explained(error));
      if (!(error instanceof ProblemError)) logFault(method, error);
      send(socket, { type: 'reply', id, reply: { ok: false, problem } });
      if (problem.code === 'data-damaged') this.options.onDamaged();
    }
  }

  private handle(socket: Socket, name: string, params: unknown): unknown {
    if (!Object.hasOwn(requests, name)) throw new ProblemError('invalid', `The engine does not know “${name}”.`);
    const method = name as Method;
    const checked = requests[method].params.safeParse(params);
    if (!checked.success) throw new ProblemError('invalid', checked.error.issues[0]!.message);
    const handler = this.options.handlers[method] as (
      params: unknown,
      window: Window,
    ) => unknown;
    return handler(checked.data, this.sockets.get(socket)!);
  }
}

function isSame(given: string, key: string) {
  const [a, b] = [Buffer.from(given), Buffer.from(key)];
  return a.length === b.length && timingSafeEqual(a, b);
}

function send(socket: Socket, message: EngineMessage) {
  if (socket.writableLength > MOST_WAITING) socket.destroy();
  if (socket.writable) socket.write(`${JSON.stringify(message)}\n`);
}
