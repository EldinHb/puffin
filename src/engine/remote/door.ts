import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import { ports } from '../../platform/index.ts';
import { FILE_NAME_HEADER, LARGEST_FILE, PROOF_HEADER, SOCKET_NAME, PairRequest, ProblemError, PROTOCOL_VERSION, REMOTE_PATHS, fileSize, toProblem, type Me, type Paired, type Problem, type SignedOff } from '../../protocol/index.ts';
import { decodedPath } from '../../system/panel-files.ts';
import { explained } from '../../system/problems.ts';
import type { Files } from '../files.ts';
import { logFault } from '../log.ts';
import { LONGEST_REQUEST, type Afar, type Carried, type Line } from '../server.ts';
import type { SignsWith } from '../store.ts';
import { HEADERS, sendFile, sendPage, sendPanel } from './pages.ts';
import type { PanelFile } from './panels.ts';

// The port on which the engine hears what comes from other devices. Only this computer reaches it, but that is no wall:
// every program here can, an agent in its sandbox too, and so can every web page that is open here, in the name of the
// user's browser. So the first thing is always whether a request is for our address and from our own page. Nothing that
// comes with it says who somebody is but the cookie or the token.

/** In milliseconds. A computer can sleep, so a silent connection is counted in rounds and not by the clock. */
export const HEARTBEAT = { every: 25_000, rounds: 3 };
/** Of all devices together, and of one, so that a broken one leaves room for the others. */
const MOST = { connections: 32, ofOne: 8, uploads: 4 };
/**
 * How long the head of a request can be, in bytes. A browser sends the cookies of one port of this computer to all others, so what a page of a server
 * on localhost keeps comes along here too, and that must not shut the user out.
 */
export const LONGEST_HEAD = 65_536;
/** What a page sends when it pairs, in bytes. */
const LONGEST_PAIR = 10_000;
/** How long that may take, in milliseconds. */
const PAIR_TIME = 15_000;
/** How long the other side may say nothing while it sends something, in milliseconds. */
const STILL = 60_000;
/** After the last words on a line, in milliseconds. */
const LAST_WORDS = 2000;
/** The longest that browsers keep one, in seconds. Each visit begins it anew. */
const COOKIE_LASTS = 400 * 24 * 3600;

export interface SignedIn {
  id: string;
  signsWith: SignsWith;
}

export interface DoorOptions {
  build: string;
  /** With the web client. It can be missing. */
  web: string;
  files: Files;
  /** A file of a panel that a device has open, by the token in its address. Null when there is none (any more). */
  panelFile(token: string, path: string): PanelFile | null;
  /** Puts the name of the cookie apart from that of another Puffin on this computer: a browser sends the cookies of one port to all others. */
  cookieId: () => string;
  /** Throws when the code is not right. `before` is the device that asks, when it is paired already. */
  pair(request: PairRequest, before: string | null): Paired & { secret: string };
  deviceWith(secret: string): SignedIn | undefined;
  /** Whether this is the proof that the page with this cookie got when it paired. */
  isProof(secret: string, proof: string): boolean;
  /** A device wants to be gone from here. */
  remove(deviceId: string): void;
  /** Its name, and that of this computer. */
  about(deviceId: string): Pick<Me, 'name' | 'computer'>;
  accept(line: Line, afar: Afar): Carried;
  /** How many connections a device has now, each time that this changes. */
  onConnections(deviceId: string, count: number): void;
}

/** Its own words for a status that is not 400. */
const STATUS: Partial<Record<Problem['code'], number>> = { 'not-paired': 401, 'too-many': 429, busy: 429, 'not-found': 404, 'disk-full': 507, internal: 500, 'remote-off': 503 };

const NOT_PAIRED = new ProblemError('not-paired', 'This device is not paired with Puffin.', 'Pair it, with a new code from the settings of Puffin.');
const REMOVED = new ProblemError('not-paired', 'This device was removed from Puffin.', 'Pair it again to go on.');
const TURNED_OFF = new ProblemError('remote-off', 'Using Puffin from other devices was turned off, or Puffin stopped there.', 'Look at Puffin on the computer itself.');
const TOO_MANY = new ProblemError('too-many', 'Too much is open from other devices at once.', 'Close a page of Puffin that you do not use.');

/** A request that is not from our own page or a client of ours. It hears nothing about why. */
class Stranger extends Error {
  constructor(readonly status: number) {
    super('Not for us.');
  }
}

export class Door {
  private server: Server | null = null;
  private readonly sockets = new WebSocketServer({ noServer: true, maxPayload: LONGEST_REQUEST, perMessageDeflate: false, clientTracking: false, handleProtocols: (all) => all.has(SOCKET_NAME) && SOCKET_NAME });
  /** By device, what ends each of its connections and of its requests that are going on. */
  private readonly open = new Map<string, Set<(problem: Problem) => void>>();
  private readonly counts = new Map<string, number>();
  private uploads = 0;
  /** Where the devices find this, as a browser writes it. Until it is known, nobody is let in. */
  private origin: string | null = null;

  constructor(private readonly options: DoorOptions) {}

  get port(): number | null {
    return (this.server?.address() as AddressInfo | null)?.port ?? null;
  }

  setAddress(address: string) {
    this.origin = new URL(address).origin;
  }

  /** On the port that it had before when that is free, and otherwise on another one. */
  async listen(before: number | null): Promise<number> {
    if (this.port !== null) return this.port;
    const server = createServer({ maxHeaderSize: LONGEST_HEAD, headersTimeout: 10_000, requestTimeout: 0, keepAliveTimeout: 65_000 }, (request, response) => void this.answer(request, response));
    server.maxConnections = 200;
    server.on('upgrade', (request, socket, head) => this.upgrade(request, socket, head));
    server.on('clientError', (_, socket) => socket.destroy());
    const at = (port: number) =>
      new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen({ port, host: ports.local, exclusive: true }, () => {
          server.off('error', reject);
          resolve();
        });
      });
    await (before === null ? at(0) : at(before).catch(() => at(0)));
    server.on('error', (error) => logFault('hearing other devices', error));
    this.server = server;
    return this.port!;
  }

  /** Ends everything at once, and refuses all that still comes. The port stays taken. */
  shut() {
    this.origin = null;
    for (const id of [...this.open.keys()]) this.endAll(id, TURNED_OFF.problem);
    this.server?.closeAllConnections();
  }

  /** From now on another program can have the port. */
  close() {
    this.shut();
    const { server } = this;
    this.server = null;
    server?.close();
    server?.closeAllConnections();
  }

  /** Ends all that a device has open, at once. */
  removed = (deviceId: string) => this.endAll(deviceId, REMOVED.problem);

  private endAll(deviceId: string, problem: Problem) {
    for (const end of [...(this.open.get(deviceId) ?? [])]) end(problem);
  }

  /** Until it is over, `end` is how to end it. Returns what says that it is over. */
  private begun(deviceId: string, end: (problem: Problem) => void): () => void {
    const all = this.open.get(deviceId) ?? new Set();
    this.open.set(deviceId, all.add(end));
    return () => {
      if (all.delete(end) && !all.size && this.open.get(deviceId) === all) this.open.delete(deviceId);
    };
  }

  // ---- Who is it ----

  /** Throws when the request is not for our address. */
  private checkAddress({ headers }: IncomingMessage) {
    if (headers['tailscale-funnel-request'] !== undefined) throw new Stranger(403); // From anywhere on the internet.
    if (this.origin === null) throw new Stranger(503);
    // Another name can lead to this computer too (DNS rebinding), and then a page from there asks.
    if (headers.host?.toLowerCase() !== new URL(this.origin).host) throw new Stranger(421);
  }

  /** Throws when the request is not for our address, or a page of somebody else makes it. */
  private check(request: IncomingMessage, isPage = false) {
    this.checkAddress(request);
    const { headers } = request;
    if (headers.origin !== undefined && headers.origin !== this.origin) throw new Stranger(403);
    // A browser says it here also where it sends no origin. Other computers of the same network count as the same site, so that is not enough.
    const site = headers['sec-fetch-site'];
    if (!isPage && site !== undefined && site !== 'same-origin' && site !== 'none') throw new Stranger(403);
  }

  /**
   * A browser sends the cookie also to what the user serves on another port of this computer, and whoever is there could use it here. So what gives a hold on
   * the computer needs the proof too (`proves`), which the page keeps where only pages of our own address can read it. `changes` is for what a page of
   * somebody else would like to do in the name of the user.
   */
  private signedIn({ headers }: IncomingMessage, needs: 'cookie' | 'changes' | 'proves'): SignedIn {
    const { authorization } = headers;
    const isCookie = authorization === undefined;
    const secret = isCookie ? cookieIn(headers.cookie, this.cookieName()) : /^Bearer ([\w-]{20,200})$/.exec(authorization)?.[1];
    const device = secret === undefined ? undefined : this.options.deviceWith(secret);
    // A token that was given to a page never counts as one that a program sends itself, and the other way round.
    if (!device || device.signsWith !== (isCookie ? 'cookie' : 'token')) throw NOT_PAIRED;
    if (!isCookie) return device;
    if (needs !== 'cookie' && headers.origin === undefined) throw new Stranger(403);
    // One that is wrong never counts, also where none is needed: so a page hears that it has to pair again.
    const proof = proofIn(headers);
    if (proof === undefined ? needs === 'proves' : !this.options.isProof(secret!, proof)) throw NOT_PAIRED;
    return device;
  }

  private cookieName = () => `__Host-puffin-${this.options.cookieId()}`;
  private cookie = (secret: string, lasts = COOKIE_LASTS) => `${this.cookieName()}=${secret}; Path=/; Max-Age=${lasts}; HttpOnly; Secure; SameSite=Strict`;

  // ---- Requests ----

  private async answer(request: IncomingMessage, response: ServerResponse) {
    response.on('error', () => {});
    try {
      const [path = '/'] = (request.url ?? '/').split('?');
      if (path.startsWith(`${REMOTE_PATHS.panels}/`)) return this.givePanel(request, response, path.slice(REMOTE_PATHS.panels.length + 1));
      const isFile = path.startsWith(`${REMOTE_PATHS.files}/`);
      const isPage = !isFile && !(Object.values(REMOTE_PATHS) as string[]).includes(path);
      this.check(request, isPage);
      const isRead = request.method === 'GET' || request.method === 'HEAD';
      if (isPage && isRead) await sendPage(request, response, this.options.web, path, this.origin!);
      else if (isFile && isRead) await this.giveFile(request, response, path.slice(REMOTE_PATHS.files.length + 1));
      else if (path === REMOTE_PATHS.files && request.method === 'POST') await this.takeFile(request, response);
      else if (path === REMOTE_PATHS.pair && request.method === 'POST') await this.pair(request, response);
      else if (path === REMOTE_PATHS.me && request.method === 'GET') this.sayMe(request, response);
      else if (path === REMOTE_PATHS.me && request.method === 'DELETE') this.signOff(request, response);
      else throw new Stranger(path === REMOTE_PATHS.socket ? 426 : 405);
    } catch (error) {
      this.refuse(request, response, error);
    }
  }

  private refuse(request: IncomingMessage, response: ServerResponse, error: unknown) {
    if (response.headersSent || response.destroyed) return void response.destroy(); // Halfway a file: the other side sees that it is not whole.
    // What still comes of a file is not kept, and not waited for either.
    if (!request.complete) {
      request.resume();
      setTimeout(() => request.complete || request.destroy(), LAST_WORDS).unref();
    }
    if (error instanceof Stranger) return void response.writeHead(error.status, { ...HEADERS, 'content-type': 'text/plain; charset=utf-8' }).end('No.\n');
    const known = explained(error);
    if (!(known instanceof ProblemError)) logFault('answering another device', error);
    const problem = toProblem(known);
    sendJson(response, STATUS[problem.code] ?? 400, { ok: false, problem });
  }

  private async pair(request: IncomingMessage, response: ServerResponse) {
    // Of all types that a page of somebody else can send without asking first, none is this one.
    if (request.headers['content-type']?.split(';')[0]!.trim().toLowerCase() !== 'application/json') throw new Stranger(415);
    const asked = PairRequest.safeParse(await jsonOf(request));
    if (!asked.success) throw new ProblemError('invalid', asked.error.issues[0]!.message);
    if (this.origin === null) throw new Stranger(503); // It was turned off meanwhile.
    if (!asked.data.wantsToken && request.headers.origin === undefined) throw new Stranger(403);
    const { secret, ...paired } = this.options.pair(asked.data, asked.data.wantsToken ? null : this.pairedBefore(request));
    if (!asked.data.wantsToken) response.setHeader('set-cookie', this.cookie(secret));
    sendJson(response, 200, { ok: true, value: paired });
  }

  /** A page that lost its proof, such as when the browser emptied its storage, still has its cookie. */
  private pairedBefore({ headers }: IncomingMessage): string | null {
    const secret = cookieIn(headers.cookie, this.cookieName());
    const device = secret === undefined ? undefined : this.options.deviceWith(secret);
    return device?.signsWith === 'cookie' ? device.id : null;
  }

  private sayMe(request: IncomingMessage, response: ServerResponse) {
    const device = this.signedIn(request, 'cookie');
    if (device.signsWith === 'cookie') response.setHeader('set-cookie', this.cookie(cookieIn(request.headers.cookie, this.cookieName())!));
    const me: Me = { deviceId: device.id, ...this.options.about(device.id), protocol: PROTOCOL_VERSION, build: this.options.build };
    sendJson(response, 200, { ok: true, value: me });
  }

  private signOff(request: IncomingMessage, response: ServerResponse) {
    const device = this.signedIn(request, 'changes');
    this.options.remove(device.id);
    if (device.signsWith === 'cookie') response.setHeader('set-cookie', this.cookie('', 0));
    const gone: SignedOff = { deviceId: device.id };
    sendJson(response, 200, { ok: true, value: gone });
  }

  private async giveFile(request: IncomingMessage, response: ServerResponse, id: string) {
    const device = this.signedIn(request, 'cookie'); // A picture in the page cannot send more. Nobody can guess the id.
    const found = this.options.files.given(id);
    if (!found) throw new ProblemError('not-found', 'Puffin does not have this file any more.');
    const over = this.begun(device.id, () => response.destroy());
    try {
      await sendFile(request, response, found.path, found.file);
    } catch (error) {
      if (!response.destroyed) throw error; // Or nobody waits for it any more.
    } finally {
      over();
    }
  }

  private async takeFile(request: IncomingMessage, response: ServerResponse) {
    const device = this.signedIn(request, 'proves');
    if (request.headers['content-type'] !== 'application/octet-stream') throw new Stranger(415);
    const name = nameIn(request.headers[FILE_NAME_HEADER]);
    if (name === null) throw new ProblemError('invalid', 'A file needs a name.');
    if (Number(request.headers['content-length'] ?? 0) > LARGEST_FILE) throw new ProblemError('invalid', `“${name}” is too large. A file can be ${fileSize(LARGEST_FILE)}.`, 'Make it smaller, then add it again.');
    if (this.uploads >= MOST.uploads) throw new ProblemError('busy', 'Other files are still on their way.', 'Wait until those are there, then add this one again.');
    this.uploads++;
    const over = this.begun(device.id, () => request.destroy());
    try {
      const value = await this.options.files.receive(name, withoutStandstill(request));
      sendJson(response, 200, { ok: true, value });
    } catch (error) {
      if (request.destroyed && !request.complete) return void response.destroy(); // It broke off, and nobody is there to hear it.
      throw error;
    } finally {
      this.uploads--;
      over();
    }
  }

  /**
   * A file of a panel. Its frame is a page without an origin, so what it loads carries no cookie, says "null" for its origin and counts as from another
   * site: the token in the address is what lets it in. A page of it is what the frame itself is sent to, which our page does, so that needs the
   * cookie of the device too.
   */
  private givePanel(request: IncomingMessage, response: ServerResponse, rest: string) {
    this.checkAddress(request);
    const { origin } = request.headers;
    if (origin !== undefined && origin !== 'null' && origin !== this.origin) throw new Stranger(403);
    if (request.method !== 'GET' && request.method !== 'HEAD') throw new Stranger(405);
    const [, token, name] = /^([\w-]+)\/(.+)$/.exec(rest) ?? [];
    const path = name === undefined ? null : decodedPath(name);
    const found = token !== undefined && path !== null ? this.options.panelFile(token, path) : null;
    if (!found) throw new Stranger(404);
    if (found.type.startsWith('text/html') && this.signedIn(request, 'cookie').id !== found.deviceId) throw NOT_PAIRED;
    sendPanel(request, response, found, `${this.origin!}${REMOTE_PATHS.panels}/${token}/`, this.origin!);
  }

  // ---- Connections ----

  private upgrade(request: IncomingMessage, socket: Duplex, head: Buffer) {
    socket.on('error', () => socket.destroy());
    try {
      if (request.url !== REMOTE_PATHS.socket) throw new Stranger(404);
      this.check(request);
      const device = this.signedIn(request, 'proves');
      const count = this.counts.get(device.id) ?? 0;
      if (count >= MOST.ofOne || [...this.counts.values()].reduce((all, one) => all + one, 0) >= MOST.connections) throw TOO_MANY;
      this.sockets.handleUpgrade(request, socket, head, (one) => this.follow(one, device));
    } catch (error) {
      if (!(error instanceof Stranger || error instanceof ProblemError)) logFault('connecting another device', error);
      const status = error instanceof Stranger ? error.status : error instanceof ProblemError ? (STATUS[error.problem.code] ?? 400) : 500;
      socket.end(`HTTP/1.1 ${status} No\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
      setTimeout(() => socket.destroy(), LAST_WORDS).unref();
    }
  }

  private follow(socket: WebSocket, { id, signsWith }: SignedIn) {
    let rounds = 0;
    let waited = 0;
    const alive = () => void (rounds = 0);
    const heart = setInterval(() => {
      // What still goes out is a sign of life too: a slow phone answers only after it.
      if (socket.bufferedAmount < waited) alive();
      waited = socket.bufferedAmount;
      if (rounds++ >= HEARTBEAT.rounds) socket.terminate();
      else if (socket.readyState === socket.OPEN) socket.ping();
    }, HEARTBEAT.every);
    const { receive, closed, refuse } = this.options.accept(
      {
        isOpen: () => socket.readyState === socket.OPEN,
        write: (text) => socket.send(text, () => {}),
        waiting: () => socket.bufferedAmount,
        end: () => {
          socket.close(1000);
          setTimeout(() => socket.terminate(), LAST_WORDS).unref();
        },
        destroy: () => socket.terminate(),
      },
      { isPage: signsWith === 'cookie', deviceId: id },
    );
    const over = this.begun(id, (problem) => {
      refuse(problem);
      left();
    });
    let isOver = false;
    const left = () => {
      if (isOver) return;
      isOver = true;
      clearInterval(heart);
      over();
      closed();
      this.count(id, -1);
    };
    this.count(id, 1);
    socket.on('pong', alive);
    socket.on('message', (data, isBinary) => {
      // What came in the same piece as something that ended the connection does not count any more.
      if (isOver || socket.readyState !== socket.OPEN) return;
      alive();
      if (isBinary) socket.terminate();
      else receive((data as Buffer).toString('utf8'));
    });
    socket.on('error', () => socket.terminate());
    socket.on('close', left);
  }

  private count(id: string, more: 1 | -1) {
    const count = (this.counts.get(id) ?? 0) + more;
    if (count) this.counts.set(id, count);
    else this.counts.delete(id);
    this.options.onConnections(id, count);
  }
}

function sendJson(response: ServerResponse, status: number, value: unknown) {
  response.writeHead(status, { ...HEADERS, 'content-type': 'application/json; charset=utf-8' }).end(JSON.stringify(value));
}

/** The first one with this name. Only a page of our own address can set it, because of how the name begins. */
export function cookieIn(header: string | undefined, name: string): string | undefined {
  const [found] = (header ?? '').split(';').map((one) => one.trim()).filter((one) => one.startsWith(`${name}=`));
  return found?.slice(name.length + 1);
}

/** A page cannot choose the headers of a WebSocket, but for the names of what it speaks. */
function proofIn(headers: IncomingMessage['headers']): string | undefined {
  const given = headers[PROOF_HEADER];
  if (typeof given === 'string') return given;
  const [name, proof] = (headers['sec-websocket-protocol'] ?? '').split(',').map((one) => one.trim());
  return name === SOCKET_NAME ? proof : undefined;
}

function nameIn(header: string | string[] | undefined): string | null {
  try {
    return typeof header === 'string' && header !== '' ? decodeURIComponent(header).slice(0, 1000) : null;
  } catch {
    return null;
  }
}

/** The bytes of a request, until they stand still for too long. */
export async function* withoutStandstill(request: IncomingMessage): AsyncGenerator<Buffer> {
  const wait = () => setTimeout(() => request.destroy(), STILL);
  let timer = wait();
  try {
    for await (const piece of request) {
      clearTimeout(timer);
      yield piece as Buffer;
      timer = wait();
    }
    if (!request.complete) throw new Error('It broke off.');
  } finally {
    clearTimeout(timer);
  }
}

async function jsonOf(request: IncomingMessage): Promise<unknown> {
  const pieces: Buffer[] = [];
  let size = 0;
  const late = setTimeout(() => request.destroy(), PAIR_TIME);
  try {
    for await (const piece of request as AsyncIterable<Buffer>) {
      size += piece.length;
      if (size > LONGEST_PAIR) throw new Stranger(413);
      pieces.push(piece);
    }
  } finally {
    clearTimeout(late);
  }
  try {
    return JSON.parse(Buffer.concat(pieces).toString('utf8'));
  } catch {
    throw new ProblemError('invalid', 'This is not JSON.');
  }
}
