import { request, type IncomingHttpHeaders } from 'node:http';
import { WebSocket } from 'ws';
import { emptyState, nextState, PROOF_HEADER, PROTOCOL_VERSION, SOCKET_NAME, type ClientState, type EngineMessage, type Hello, type Method, type Paired, type Params, type Problem, type Reply } from '../src/protocol/index.ts';
import { eventually, type TestClient } from './engine-client.ts';
import { expect } from 'vitest';

// Someone who comes from afar: over HTTP and a WebSocket, as a page or another client does. The played way gives the address of the port itself.

export interface Answer {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
  json: Reply<Method>;
}

/** Sends exactly these headers, also those that `fetch` does not let anybody choose. */
export function ask(address: string, path: string, { method = 'GET', headers = {}, body }: { method?: string; headers?: Record<string, string>; body?: string | Buffer } = {}): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const { hostname, port } = new URL(address);
    const sent = request({ hostname, port, path, method, headers, agent: false }, (response) => {
      const pieces: Buffer[] = [];
      response.on('data', (piece: Buffer) => pieces.push(piece));
      response.on('error', reject);
      response.on('end', () => {
        const all = Buffer.concat(pieces);
        const isJson = response.headers['content-type']?.startsWith('application/json');
        resolve({ status: response.statusCode!, headers: response.headers, body: all, json: (isJson ? JSON.parse(all.toString()) : null) as Reply<Method> });
      });
    });
    sent.on('error', reject);
    sent.end(body);
  });
}

export async function turnOn(client: TestClient): Promise<string> {
  await client.ask('setRemote', { isOn: true });
  await eventually(() => expect(client.state.remote.state).toBe('on'));
  return client.state.remote.address!;
}

export interface Device {
  id: string;
  /** What it signs in with, for each request. */
  headers: Record<string, string>;
}

export const pairWith = (address: string, body: object, headers: Record<string, string> = {}) =>
  ask(address, '/pair', { method: 'POST', headers: { 'content-type': 'application/json', origin: address, ...headers }, body: JSON.stringify(body) });

let count = 0;
export async function pair(client: TestClient, wantsToken = false): Promise<Device> {
  const { address } = client.state.remote;
  const { code } = await client.ask('startPairing', {});
  const answer = await pairWith(address!, { code, name: `Device ${++count}`, kind: wantsToken ? 'app' : 'browser', wantsToken });
  if (!answer.json.ok) throw new Error(answer.json.problem.message);
  const { deviceId, token, proof } = answer.json.value as Paired;
  return { id: deviceId, headers: wantsToken ? { authorization: `Bearer ${token}` } : { cookie: answer.headers['set-cookie']![0]!.split(';')[0]!, origin: address!, [PROOF_HEADER]: proof! } };
}

export class RemoteClient {
  state: ClientState = emptyState;
  seq: number | null = null;
  readonly messages: EngineMessage[] = [];
  isClosed = false;
  /** The status with which it was refused, before it was a WebSocket. */
  status: number | null = null;
  readonly socket: WebSocket;
  private readonly replies = new Map<number, (reply: Reply<never>) => void>();

  constructor(address: string, headers: Record<string, string>, hello: Partial<Hello> | null = {}, from?: RemoteClient, options = {}) {
    if (from) [this.state, this.seq] = [from.state, from.seq];
    // As a page does it, which cannot choose a header here.
    const { [PROOF_HEADER]: proof, ...others } = headers;
    this.socket = new WebSocket(`${address.replace(/^http/, 'ws')}/socket`, proof === undefined ? [] : [SOCKET_NAME, proof || 'none'], { headers: others, ...options });
    this.socket.on('open', () => hello && this.write({ type: 'hello', protocol: PROTOCOL_VERSION, build: 'test', since: this.seq, ...hello }));
    this.socket.on('message', (data) => this.receive(JSON.parse((data as Buffer).toString()) as EngineMessage));
    this.socket.on('unexpected-response', (_, response) => {
      this.status = response.statusCode!;
      this.isClosed = true;
      this.socket.terminate();
    });
    this.socket.on('error', () => {});
    this.socket.on('close', () => (this.isClosed = true));
  }

  get refused(): Problem | undefined {
    return this.messages.find((one) => one.type === 'refused')?.problem;
  }

  write(message: unknown) {
    this.socket.send(JSON.stringify(message));
  }

  request<M extends Method>(method: M, params: Params<M>): Promise<Reply<M>> {
    return new Promise((resolve) => {
      const id = this.replies.size;
      this.replies.set(id, resolve);
      this.write({ type: 'request', id, method, params });
    });
  }

  private receive(message: EngineMessage) {
    this.messages.push(message);
    if (message.type === 'reply') return this.replies.get(message.id)!(message.reply as Reply<never>);
    if (message.type === 'pong') return;
    if (message.type === 'change' || (message.type === 'welcome' && message.snapshot)) this.seq = message.seq;
    this.state = nextState(this.state, message);
  }
}

export async function connected(client: RemoteClient) {
  await eventually(() => expect(client.state.connection).toBe('online'));
  return client;
}
