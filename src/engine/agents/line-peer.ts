import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { logFault } from '../log.ts';

type Fields = Record<string, unknown>;
interface Message {
  id?: number | string | null;
  method?: string;
  params?: Fields;
  result?: unknown;
  error?: { code: number; message: string };
}

interface Child {
  stdin: Writable;
  stdout: Readable;
  once(event: 'exit', listener: () => void): unknown;
}

/** What the program answered instead of a result. Its text can name files, so it is not for a log. */
export class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

/** The program is gone, so there is no answer. */
export class PeerEnded extends Error {}

/**
 * Talks with a program over its input and output, one JSON message on a line, where both sides can ask.
 * `onRequest` gives the answer, or undefined for what we do not know.
 */
export class LinePeer {
  /** Resolves when the program is gone. */
  readonly closed: Promise<void>;
  private isClosed = false;
  private count = 0;
  private readonly waiting = new Map<number | string, { resolve: (value: never) => void; reject: (error: Error) => void }>();

  constructor(
    private readonly child: Child,
    private readonly onNotification: (method: string, params: Fields) => void,
    private readonly onRequest: (method: string, params: Fields) => Promise<unknown>,
    /** Codex leaves out the version. */
    private readonly frame: object = {},
  ) {
    child.stdin.on('error', () => {}); // It is gone, and `closed` tells.
    createInterface({ input: child.stdout }).on('line', (line) => this.receive(line));
    this.closed = new Promise((resolve) => {
      child.once('exit', () => { // Not when its output closes: something that it started can hold that open.
        this.isClosed = true;
        for (const { reject } of this.waiting.values()) reject(new PeerEnded());
        this.waiting.clear();
        resolve();
      });
    });
  }

  call<T>(method: string, params: object): Promise<T> {
    if (this.isClosed) return Promise.reject(new PeerEnded());
    const id = ++this.count;
    return new Promise<T>((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.send({ id, method, params });
    });
  }

  tell(method: string, params?: object) {
    this.send({ method, ...(params && { params }) });
  }

  /** Lets the program end by itself. */
  end() {
    this.child.stdin.end();
  }

  private send(message: object) {
    if (!this.isClosed && this.child.stdin.writable) this.child.stdin.write(`${JSON.stringify({ ...this.frame, ...message })}\n`);
  }

  private receive(line: string) {
    let message: Message;
    try {
      message = JSON.parse(line) as Message;
    } catch {
      return; // Something else that was printed.
    }
    const { id, method, params = {}, result, error } = message;
    if (method === undefined) {
      const asked = this.waiting.get(id ?? '');
      this.waiting.delete(id ?? '');
      if (error) asked?.reject(new RpcError(error.code, error.message));
      else asked?.resolve(result as never);
      return;
    }
    if (id === undefined || id === null) {
      try {
        this.onNotification(method, params);
      } catch (fault) {
        logFault('reading what an agent says', fault);
      }
      return;
    }
    this.onRequest(method, params).then(
      (answer) => this.send(answer === undefined ? { id, error: { code: -32601, message: 'Not supported.' } } : { id, result: answer }),
      (fault: unknown) => {
        logFault('answering an agent', fault);
        this.send({ id, error: { code: -32603, message: 'Puffin could not answer this.' } });
      },
    );
  }
}
