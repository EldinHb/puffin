import { randomBytes, timingSafeEqual } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { Agent, createServer, request, type IncomingMessage, type OutgoingHttpHeaders, type ServerResponse } from 'node:http';
import { connect, isIP, type AddressInfo, type Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import type { Reach } from '../../protocol/index.ts';
import { farthest, isNearer, nearest, reachOfAddress } from '../../system/reach.ts';
import { hostOf, isLocalName, portOf, reachOfName } from './addresses.ts';

/** How long an address that was looked up counts, in milliseconds. */
const REMEMBERED = 30_000;
const CONNECT_TIME = 20_000;
/** Chromium can connect to where it thinks that a page will go. So long that waits for a request, in milliseconds. */
const EARLY = 3000;
/** Of one hop, and not for who gets the request. */
const HOP = ['connection', 'keep-alive', 'proxy-authorization', 'proxy-connection', 'te', 'trailer', 'transfer-encoding', 'upgrade'];

interface Known {
  addresses: string[];
  reach: Reach;
  until: number;
}

/** A name on this computer, as the system has it. */
export type LookUp = (host: string) => Promise<{ address: string; /** For a test that plays the internet on this computer. */ reach?: Reach }[]>;
export const bySystem: LookUp = (host) => lookup(host, { all: true, verbatim: true });

/** The proxy that the user's system has for an address, as `host:port`. Null for none. */
export type Upstream = (url: string) => Promise<string | null>;

/** Where a page is sent that may not go where it wants. The door says that there is nothing there, and the page stays as it was. */
export const STAY = 'http://stay.invalid/';

class Closed extends Error {}

/**
 * The only way out of the browser of one project. It looks a name up itself, and connects to what it
 * found, so that a name cannot mean one computer when it is judged and another one when it is used.
 */
export class Door {
  readonly user = 'puffin';
  readonly password = randomBytes(24).toString('hex');
  private readonly known = new Map<string, Known>();
  /** The farthest that each name was, until the door closes. */
  private readonly origins = new Map<string, Reach>();
  /** How near a page may come at this host and port, because somebody who may asked for it. */
  private readonly admitted = new Map<string, Reach>();
  /** Who waits for a host and port to be admitted. */
  private readonly waiting = new Map<string, Set<() => void>>();
  private readonly faults = new Map<string, string>();
  private readonly sockets = new Set<Duplex>();
  private readonly server = createServer((incoming, outgoing) => void this.pass(incoming, outgoing));
  private readonly agent: Agent;

  constructor(
    private readonly upstream: Upstream = () => Promise.resolve(null),
    private readonly lookUp: LookUp = bySystem,
    private readonly early = EARLY,
  ) {
    const open = (host: string, port: number) => this.connect(host, port);
    this.agent = new (class extends Agent {
      override createConnection(options: { host?: string | null; port?: number | string | null }, done?: (error: Error | null, socket: Duplex) => void) {
        open(options.host!, Number(options.port)).then((socket) => done!(null, socket), (error: Error) => done!(error, undefined as never));
        return undefined;
      }
    })({ keepAlive: true, maxFreeSockets: 32 });
    this.server.on('connect', (incoming: IncomingMessage, socket: Duplex, head: Buffer) => void this.tunnel(incoming, socket, head));
    this.server.on('connection', (socket) => {
      this.sockets.add(socket);
      socket.on('close', () => this.sockets.delete(socket));
    });
    this.server.on('clientError', (_, socket) => socket.destroy());
    this.server.headersTimeout = 0;
    this.server.requestTimeout = 0;
  }

  async listen(): Promise<number> {
    await new Promise<void>((resolve, reject) => this.server.once('error', reject).listen(0, '127.0.0.1', resolve));
    return this.port;
  }

  get port(): number {
    return (this.server.address() as AddressInfo).port;
  }

  close() {
    this.server.close();
    this.agent.destroy();
    for (const socket of this.sockets) socket.destroy();
  }

  /** How near this host is now. One that cannot be found is as far as its name looks: there is nothing to reach. */
  async reachOf(host: string): Promise<Reach> {
    return (await this.look(host).catch(() => null))?.reach ?? reachOfName(host);
  }

  /**
   * How near what comes from this host may count. A name that meant a computer on the internet stays that
   * far, also when it says later that it is this one: its page would take that nearness along.
   */
  async originOf(host: string): Promise<Reach> {
    const reach = await this.reachOf(host);
    return this.origins.get(host) ?? reach;
  }

  /** Lets pages go to this host for as long as it does not come nearer than this. Nobody comes anywhere without it. */
  admit(url: URL, reach: Reach) {
    const key = `${hostOf(url)}:${portOf(url)}`;
    this.admitted.set(key, reach);
    for (const go of this.waiting.get(key) ?? []) go();
  }

  /** Before the name is looked up: a page can ask to connect without any request, and the name alone can say something to somebody. */
  private async admission(key: string): Promise<Reach> {
    if (!this.admitted.has(key)) {
      const all = this.waiting.get(key) ?? new Set();
      this.waiting.set(key, all);
      await new Promise<void>((resolve) => {
        const go = () => (clearTimeout(timer), all.delete(go), all.size || this.waiting.delete(key), resolve());
        const timer = setTimeout(go, this.early);
        all.add(go);
      });
    }
    const reach = this.admitted.get(key);
    if (!reach) throw new Closed('Nothing asked for this address.');
    return reach;
  }

  /** The name as it was found before, without looking it up. */
  knownOf = (host: string): Reach => this.origins.get(host) ?? reachOfName(host);

  /** Why the last try to reach this one failed, in words. */
  faultOf(url: URL): string | null {
    return this.faults.get(`${hostOf(url)}:${portOf(url)}`) ?? null;
  }

  private async look(host: string): Promise<Known> {
    const before = this.known.get(host);
    if (before && before.until > Date.now()) return before;
    let found: { address: string; reach?: Reach }[];
    if (isIP(host)) found = [{ address: host }];
    // Not by the system: some of them ask the network for it.
    else if (isLocalName(host)) found = [{ address: '127.0.0.1' }, { address: '::1' }];
    else found = await this.lookUp(host);
    const now = { addresses: found.map(({ address }) => address), reach: nearest(found.map(({ address, reach }) => reach ?? reachOfAddress(address))), until: Date.now() + REMEMBERED };
    this.known.set(host, now);
    this.origins.set(host, farthest([now.reach, this.origins.get(host) ?? now.reach]));
    return now;
  }

  /** Throws `Closed` when a page may not come there. */
  private async connect(host: string, port: number): Promise<Socket> {
    const key = `${host}:${port}`;
    const admitted = await this.admission(key);
    const known = await this.look(host).catch(() => null);
    const reach = known?.reach ?? reachOfName(host);
    if (isNearer(reach, admitted)) throw new Closed(notFor(host, reach));
    const proxy = reach === 'internet' ? await this.upstream(`https://${key}/`) : null;
    if (proxy) return this.throughProxy(proxy, key);
    if (!known) throw new Error(`Puffin cannot find ${host}.`);
    let last: unknown;
    for (const address of known.addresses) {
      try {
        return await open(address, port);
      } catch (error) {
        last = error;
      }
    }
    const { code } = (last ?? {}) as NodeJS.ErrnoException;
    throw new Error(code === 'ECONNREFUSED' ? `Nothing listens on ${key}.` : code === 'ETIMEDOUT' ? `${key} does not answer.` : `Puffin cannot connect to ${key}.`);
  }

  private async throughProxy(proxy: string, target: string): Promise<Socket> {
    const socket = await open(...hostAndPort(proxy));
    return new Promise((resolve, reject) => {
      const asked = request({ method: 'CONNECT', path: target, headers: { host: target }, createConnection: () => socket });
      asked.on('connect', ({ statusCode }, tunnel, head) => {
        if (statusCode !== 200) {
          tunnel.destroy();
          return reject(new Error(statusCode === 407 ? 'The proxy of your network asks for a password, which this browser cannot give.' : `The proxy of your network does not let this browser reach ${target}.`));
        }
        if (head.length) tunnel.unshift(head);
        resolve(tunnel);
      });
      asked.on('response', () => reject(new Error('The proxy of your network gave an answer that Puffin does not understand.')));
      asked.on('error', () => reject(new Error('Puffin cannot connect to the proxy of your network.')));
      asked.end();
    });
  }

  private isKnown({ headers }: IncomingMessage): boolean {
    const given = Buffer.from(headers['proxy-authorization'] ?? '');
    const right = Buffer.from(`Basic ${Buffer.from(`${this.user}:${this.password}`).toString('base64')}`);
    return given.length === right.length && timingSafeEqual(given, right);
  }

  /** Tells the page nothing of why, because it could learn from that what there is. */
  private fault(key: string, error: unknown): number {
    this.faults.set(key, (error as Error).message);
    return error instanceof Closed ? 403 : 502;
  }

  private async tunnel(incoming: IncomingMessage, socket: Duplex, head: Buffer) {
    socket.on('error', () => socket.destroy());
    if (!this.isKnown(incoming)) return void socket.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="Puffin"\r\nContent-Length: 0\r\n\r\n');
    if (!URL.canParse(`http://${incoming.url}`)) return void socket.destroy();
    const url = new URL(`http://${incoming.url}`);
    const [host, port] = [hostOf(url), Number(url.port) || 80];
    try {
      const other = await this.connect(host, port);
      this.faults.delete(`${host}:${port}`);
      this.sockets.add(other);
      other.on('close', () => (this.sockets.delete(other), socket.destroy()));
      other.on('error', () => socket.destroy());
      socket.on('close', () => other.destroy());
      if (socket.destroyed) return void other.destroy();
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) other.write(head);
      other.pipe(socket).pipe(other);
    } catch (error) {
      socket.end(`HTTP/1.1 ${this.fault(`${host}:${port}`, error)} Closed\r\nContent-Length: 0\r\n\r\n`);
    }
  }

  private async pass(incoming: IncomingMessage, outgoing: ServerResponse) {
    if (!this.isKnown(incoming)) return void outgoing.writeHead(407, { 'proxy-authenticate': 'Basic realm="Puffin"', 'content-length': 0 }).end();
    if (incoming.url === STAY) return void outgoing.writeHead(204).end();
    if (!incoming.url?.startsWith('http://') || !URL.canParse(incoming.url)) return void outgoing.writeHead(400).end();
    const url = new URL(incoming.url);
    const [host, port] = [hostOf(url), portOf(url)];
    const key = `${host}:${port}`;
    const fail = (error: unknown) => {
      if (outgoing.headersSent) return void outgoing.destroy();
      outgoing.writeHead(this.fault(key, error), { 'content-length': 0 }).end();
    };
    // Also when a connection from before is used again.
    const admitted = await this.admission(key).catch(fail);
    if (!admitted) return;
    const reach = await this.reachOf(host);
    if (isNearer(reach, admitted)) return fail(new Closed(notFor(host, reach)));
    const proxy = reach === 'internet' ? await this.upstream(url.href) : null;
    const [proxyHost, proxyPort] = proxy ? hostAndPort(proxy) : [];
    const asked = request({
      ...(proxy ? { host: proxyHost, port: proxyPort, path: url.href } : { agent: this.agent, host, port, path: url.pathname + url.search }),
      method: incoming.method, headers: passed(incoming), setHost: false,
    });
    asked.on('response', (answer) => {
      this.faults.delete(key);
      // With 407 the browser would think that this door asks for a password.
      outgoing.writeHead(answer.statusCode === 407 ? 502 : answer.statusCode!, passed(answer));
      answer.pipe(outgoing);
      answer.on('error', () => outgoing.destroy());
    });
    asked.on('error', fail);
    outgoing.on('close', () => asked.destroy());
    incoming.pipe(asked);
  }
}

const notFor = (host: string, reach: Reach) => `${host} is ${reach === 'computer' ? 'on this computer' : 'in your own network'}, and a page from further away may not reach it.`;

function hostAndPort(proxy: string): [string, number] {
  const url = new URL(`http://${proxy}`);
  return [hostOf(url), portOf(url)];
}

/** The headers as they came, with those that come twice, and without those of this hop. */
function passed({ rawHeaders, headers }: IncomingMessage): OutgoingHttpHeaders {
  const left = new Set([...HOP, ...(headers.connection ?? '').split(',').map((name) => name.trim().toLowerCase())]);
  const all: Record<string, string[]> = {};
  for (let at = 0; at < rawHeaders.length; at += 2) {
    const name = rawHeaders[at]!.toLowerCase();
    if (!left.has(name)) (all[name] ??= []).push(rawHeaders[at + 1]!);
  }
  return Object.fromEntries(Object.entries(all).map(([name, values]) => [name, values.length === 1 ? values[0]! : values]));
}

function open(address: string, port: number): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: address, port });
    socket.setNoDelay(true);
    socket.setTimeout(CONNECT_TIME, () => socket.destroy(Object.assign(new Error('slow'), { code: 'ETIMEDOUT' })));
    socket.once('connect', () => {
      socket.setTimeout(0);
      socket.off('error', reject);
      socket.on('error', () => socket.destroy());
      resolve(socket);
    });
    socket.once('error', reject);
  });
}
