import type { WebContents } from 'electron';
import { spawn, type ChildProcess } from 'node:child_process';
import { closeSync, openSync } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { ProblemError, readLines, toProblem, type ClientMessage, type EngineMessage, type Problem } from '../protocol/index.ts';
import type { Home } from './home.ts';

/** What the preload receives. "open" means: say hello now. */
export type LinkEvent = EngineMessage | { type: 'open' } | { type: 'offline'; problem: Problem | null };

const START_TIME = 10_000;
const RETRY_AFTER = 500;

/** Keeps one window connected to the engine, starts the engine when there is none, and passes messages on. */
export class EngineLink {
  private readonly stopped = new AbortController();
  private socket: Socket | null = null;

  constructor(
    private readonly window: WebContents,
    private readonly home: Home,
    /** Chosen by the page. Goes with every event, so that it can tell its connections apart. */
    readonly connection: number,
  ) {
    void this.keepConnected();
  }

  send(message: ClientMessage) {
    this.socket?.write(`${JSON.stringify(message)}\n`);
  }

  close() {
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
        console.error(error);
        problem = toProblem(error);
      }
      this.tell({ type: 'offline', problem });
      await sleep(RETRY_AFTER);
    }
  }

  /** Passes messages on until the connection ends. */
  private follow(socket: Socket): Promise<void> {
    return new Promise((resolve) => {
      this.socket = socket;
      socket.setEncoding('utf8');
      socket.on('data', readLines((line) => this.tell(JSON.parse(line) as EngineMessage)));
      socket.on('error', () => {}); // A close always follows.
      socket.on('close', () => {
        this.socket = null;
        resolve();
      });
      this.tell({ type: 'open' });
    });
  }

  private tell(event: LinkEvent) {
    if (!this.stopped.signal.aborted && !this.window.isDestroyed()) this.window.send('engine:event', this.connection, event);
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
  throw new ProblemError(
    'offline',
    'The engine did not start.',
    `Puffin keeps trying. The reason is at the end of ${join(home.folder, 'engine.log')}.`,
  );
}

function tryConnect(path: string): Promise<Socket | null> {
  return new Promise((resolve) => {
    const socket = connect(path);
    socket.once('connect', () => resolve(socket));
    socket.once('error', () => resolve(null));
  });
}

/** The engine is a process of its own, so that agents go on when the app quits. */
function startEngine({ folder, socketPath, agent }: Home) {
  const log = openSync(join(folder, 'engine.log'), 'a', 0o600);
  const script = join(import.meta.dirname, 'engine.js');
  const engine = spawn(process.execPath, [script, folder, socketPath, agent], {
    cwd: folder,
    detached: true,
    stdio: ['ignore', log, log],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  });
  closeSync(log);
  engine.on('error', (error) => console.error(error));
  engine.unref();
  return engine;
}
