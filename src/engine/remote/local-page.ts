import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { connect, type AddressInfo, type Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { ports } from '../../platform/index.ts';
import { logFault } from '../log.ts';
import { cookieIn, LONGEST_HEAD, withoutStandstill } from './door.ts';
import { fromServer, toServer } from './local-headers.ts';
import { HEADERS } from './pages.ts';
import { newToken, tokenHash } from './pairing.ts';

// One server on localhost, as devices see it: a port of its own on this computer, to which Tailscale leads, and which
// passes on to that server what a signed-in device asks. Only this computer reaches it, but that is no wall, as for the
// door. Who has no cookie of it reaches nothing.
//
// A browser sends a cookie to every port of a name, so also to whatever else the user serves at the name of this computer.
// So a cookie counts only from where its ticket came from: the account of Tailscale, which Tailscale itself writes into
// each request, or without one the address of the device.

/**
 * In milliseconds: how long the ticket in an address counts, how long an address stays open that nobody uses, and how long
 * a server can leave a request without any answer.
 */
export const LOCAL = { ticket: 60_000, unused: 12 * 3600_000, answer: 120_000 };
const TICKET = 'puffin-ticket';
/** A page of a server can ask for hundreds of files at once, and Tailscale opens a connection for each. */
const MOST = { connections: 512, sockets: 100, sessions: 10 };
/** How long a browser keeps the cookie, in seconds. It counts for as long as Puffin knows it. */
const COOKIE_LASTS = 30 * 24 * 3600;
/** To a server on this computer, in milliseconds. */
const CONNECT = 3000;
const LAST_WORDS = 2000;

export interface AroundPage {
  /** Puts the name of the cookie apart from that of another Puffin on this computer. */
  cookieId(): string;
  /** Nobody used it for too long. */
  unused(): void;
  now(): number;
}

/** As a browser on this computer does: "localhost" is both addresses, and that of IPv6 goes first. Fails when nothing listens. */
export async function connectLocal(port: number): Promise<Socket> {
  const to = (host: string) =>
    new Promise<Socket>((resolve, reject) => {
      const socket = connect({ host, port });
      const timer = setTimeout(() => socket.destroy(new Error('It does not answer.')), CONNECT);
      socket.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      socket.once('connect', () => {
        clearTimeout(timer);
        socket.removeAllListeners('error');
        socket.on('error', () => socket.destroy());
        resolve(socket);
      });
    });
  return to('::1').catch(() => to(ports.local));
}

export class LocalPage {
  private server: Server | null = null;
  /** Where devices find it, as a browser writes it. Until it is known, and once it is closed, nobody is let in. */
  origin: string | null = null;
  isShut = false;
  private usedAt: number;
  /** By hash, whose it is. A ticket counts once, a cookie until its device or this address goes, and only `from` where its ticket came from. */
  private readonly tickets = new Map<string, { deviceId: string; until: number }>();
  private readonly sessions = new Map<string, { deviceId: string; from: string }>();
  /** What goes on now, each with what ends it. */
  private readonly open = new Set<{ deviceId: string; end: () => void }>();
  private sockets = 0;

  constructor(
    /** That of the server. */
    readonly port: number,
    private readonly around: AroundPage,
  ) {
    this.usedAt = around.now();
  }

  /** The port of this one, on this computer. */
  get proxy(): number | null {
    return (this.server?.address() as AddressInfo | null)?.port ?? null;
  }

  async listen(): Promise<number> {
    const server = createServer({ maxHeaderSize: LONGEST_HEAD, headersTimeout: 10_000, requestTimeout: 0, keepAliveTimeout: 65_000 }, (request, response) => void this.answer(request, response));
    server.maxConnections = MOST.connections;
    server.on('upgrade', (request, socket, head) => void this.upgrade(request, socket, head));
    server.on('clientError', (_, socket) => socket.destroy());
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen({ port: 0, host: ports.local, exclusive: true }, () => {
        server.off('error', reject);
        resolve();
      });
    });
    server.on('error', (error) => logFault('leading a device to localhost', error));
    this.server = server;
    return this.proxy!;
  }

  /** The address that signs this device in, once. `path` begins with "/" and is written as in an address. */
  addressFor(deviceId: string, path: string): string {
    const now = this.around.now();
    this.usedAt = now;
    for (const [hash, { until }] of this.tickets) if (until <= now) this.tickets.delete(hash);
    const ticket = newToken();
    this.tickets.set(tokenHash(ticket), { deviceId, until: now + LOCAL.ticket });
    const url = new URL(path, this.origin!);
    return `${this.origin!}${url.pathname}${url.search}${url.search ? '&' : '?'}${TICKET}=${ticket}${url.hash}`;
  }

  get isUnused() {
    return this.around.now() - this.usedAt >= LOCAL.unused;
  }

  /** Ends all that the device has open here, and forgets what it signs in with. */
  removed(deviceId: string) {
    for (const [hash, one] of this.tickets) if (one.deviceId === deviceId) this.tickets.delete(hash);
    for (const [hash, one] of this.sessions) if (one.deviceId === deviceId) this.sessions.delete(hash);
    for (const one of [...this.open]) if (one.deviceId === deviceId) one.end();
  }

  /**
   * It is opened again. When nobody used it for so long that it was over, who was signed in is not any more: no sweep may
   * have come by yet, such as after the computer slept.
   */
  renew() {
    if (this.isUnused) this.signOut();
    this.usedAt = this.around.now();
  }

  /** Ends everything, and refuses all that still comes. The port stays taken. */
  shut() {
    this.isShut = true;
    this.origin = null;
    this.signOut();
    this.server?.closeAllConnections();
  }

  private signOut() {
    this.tickets.clear();
    this.sessions.clear();
    for (const one of [...this.open]) one.end();
  }

  /** From now on another program can have the port. */
  close() {
    this.shut();
    this.server?.close();
    this.server = null;
  }

  // ---- Who is it ----

  /** The status with which it is refused, or nothing when the request is for this address and from its own page. */
  private refusal({ headers }: IncomingMessage): number | null {
    if (headers['tailscale-funnel-request'] !== undefined) return 403; // From anywhere on the internet.
    if (this.origin === null) return 503;
    // Another name can lead to this computer too (DNS rebinding), and then a page from there asks.
    if (headers.host?.toLowerCase() !== new URL(this.origin).host) return 421;
    const site = headers['sec-fetch-site'];
    // A form of our own page says "null" when the server told the browser to name no origin.
    if (headers.origin !== undefined && headers.origin !== this.origin && !(headers.origin === 'null' && site === 'same-origin')) return 403;
    // Another port of this computer, or Puffin itself, can send the user here, and no more.
    if ((site === 'same-site' || site === 'cross-site') && headers['sec-fetch-mode'] !== 'navigate') return 403;
    return null;
  }

  private cookieName = () => `__Host-puffin-${this.around.cookieId()}-local-${this.port}`;

  private deviceOf({ headers }: IncomingMessage): string | null {
    const secret = cookieIn(headers.cookie, this.cookieName());
    const session = secret === undefined ? undefined : this.sessions.get(tokenHash(secret));
    return session && session.from === whereFrom(headers) ? session.deviceId : null;
  }

  /** The cookie for a ticket that counts, which then counts no more. */
  private signIn(ticket: string, from: string): string | null {
    const hash = tokenHash(ticket);
    const found = this.tickets.get(hash);
    this.tickets.delete(hash);
    if (!found || found.until <= this.around.now()) return null;
    const secret = newToken();
    const others = [...this.sessions].filter(([, { deviceId }]) => deviceId === found.deviceId);
    for (const [old] of others.slice(0, Math.max(0, others.length - MOST.sessions + 1))) this.sessions.delete(old);
    this.sessions.set(tokenHash(secret), { deviceId: found.deviceId, from });
    return `${this.cookieName()}=${secret}; Path=/; Max-Age=${COOKIE_LASTS}; HttpOnly; Secure; SameSite=Lax`;
  }

  /** Looks whether it is still used, before a request counts as use. */
  private isStillOpen(): boolean {
    if (this.isUnused) this.around.unused();
    if (this.isShut) return false;
    this.usedAt = this.around.now();
    return true;
  }

  private begun(deviceId: string, end: () => void): () => void {
    const one = { deviceId, end };
    this.open.add(one);
    return () => void this.open.delete(one);
  }

  // ---- Requests ----

  private async answer(request: IncomingMessage, response: ServerResponse) {
    response.on('error', () => {});
    try {
      const refusal = this.refusal(request);
      if (refusal !== null) return say(request, response, refusal, 'No.');
      const [ticket, path] = withoutTicket(request.url ?? '');
      if (!path.startsWith('/')) return say(request, response, 400, 'No.');
      // Only a browser that goes there, and not one that only asks about it.
      if (ticket !== null && request.method === 'GET') {
        const cookie = this.signIn(ticket, whereFrom(request.headers));
        // A page that is loaded again can still have the ticket in its address, and has the cookie.
        if (cookie === null && this.deviceOf(request) === null) return this.sayNotSignedIn(request, response);
        response.writeHead(303, { ...HEADERS, location: this.origin! + path, ...(cookie !== null && { 'set-cookie': cookie }) }).end();
        return;
      }
      const deviceId = this.deviceOf(request);
      if (deviceId === null) return this.sayNotSignedIn(request, response);
      if (!this.isStillOpen()) return say(request, response, 503, 'No.');
      await this.pass(request, response, deviceId, path);
    } catch (error) {
      logFault('passing on to localhost', error);
      if (response.headersSent) response.destroy();
      else say(request, response, 502, 'No.');
    }
  }

  private sayNotSignedIn(request: IncomingMessage, response: ServerResponse) {
    page(request, response, 401, 'Open this from Puffin', `This address shows port ${this.port} of your computer. Open it from Puffin, which signs this browser in.`);
  }

  private sayNothingThere(request: IncomingMessage, response: ServerResponse) {
    page(request, response, 502, 'Nothing answers', `Nothing on your computer answers on port ${this.port}. Start the server there, then load this page again.`);
  }

  private saySilent(request: IncomingMessage, response: ServerResponse) {
    if (response.headersSent || response.destroyed) return;
    page(request, response, 504, 'No answer', `The server on port ${this.port} of your computer took the request and did not answer. Look at it there, then load this page again.`);
  }

  private async pass(request: IncomingMessage, response: ServerResponse, deviceId: string, path: string) {
    const coding = request.headers['transfer-encoding'];
    // Anything else would change on the way, and a server can then read another end of the request than we did.
    if (coding !== undefined && coding.trim().toLowerCase() !== 'chunked') return say(request, response, 501, 'No.');
    const origin = this.origin!;
    let socket: Socket | undefined;
    const over = this.begun(deviceId, () => {
      socket?.destroy();
      response.destroy();
    });
    response.once('close', () => {
      socket?.destroy();
      over();
    });
    try {
      socket = await connectLocal(this.port);
    } catch {
      return this.sayNothingThere(request, response);
    }
    if (response.destroyed) return void socket.destroy();
    const headers = toServer(request.headersDistinct, this.port, origin);
    // Where the request ends is said by us, whatever the other side calls its headers of one hop.
    const length = request.headers['content-length'];
    if (length !== undefined) headers['content-length'] = length;
    if (coding !== undefined) headers['transfer-encoding'] = 'chunked';
    const sent = httpRequest({ createConnection: () => socket, method: request.method, path, headers });
    // Once the answer began, its own end says how it went: a server can answer and stop reading what is still sent.
    sent.on('error', () => void (response.headersSent || this.sayNothingThere(request, response)));
    // Until the answer begins, from the last piece that went to the server. After that a stream can say nothing for as long as it likes.
    const silent = setTimeout(() => {
      this.saySilent(request, response);
      sent.destroy();
    }, LOCAL.answer);
    response.once('close', () => clearTimeout(silent));
    sent.on('upgrade', (_, other) => {
      other.destroy();
      response.destroy();
    });
    sent.on('response', (answer) => {
      clearTimeout(silent);
      try {
        response.writeHead(answer.statusCode!, fromServer(answer.headersDistinct, this.port, origin));
      } catch (error) {
        logFault('the answer of a server on localhost', error);
        return void response.destroy();
      }
      // A stream of events says nothing for a long time, and the browser waits for the head.
      response.flushHeaders();
      void pipeline(answer, response).catch(() => {});
    });
    if (coding === undefined && length === undefined) return void sent.end();
    const going = async function* () {
      for await (const piece of withoutStandstill(request)) {
        if (!response.headersSent) silent.refresh();
        yield piece;
      }
    };
    void pipeline(going(), sent).catch(() => {});
  }

  // ---- WebSockets ----

  private async upgrade(request: IncomingMessage, socket: Duplex, head: Buffer) {
    socket.on('error', () => socket.destroy());
    const no = (status: number) => {
      socket.end(`HTTP/1.1 ${status} No\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
      setTimeout(() => socket.destroy(), LAST_WORDS).unref();
    };
    try {
      const refusal = this.refusal(request);
      if (refusal !== null) return no(refusal);
      // A browser always says from which page a WebSocket comes.
      if (request.headers.origin !== this.origin) return no(403);
      if (request.method !== 'GET' || request.headers.upgrade?.toLowerCase() !== 'websocket') return no(400);
      const deviceId = this.deviceOf(request);
      if (deviceId === null) return no(401);
      if (!this.isStillOpen()) return no(503);
      if (this.sockets >= MOST.sockets) return no(429);
      const origin = this.origin;
      const [, path] = withoutTicket(request.url ?? '');
      if (!path.startsWith('/')) return no(400);
      let server: Socket | undefined;
      let other: Duplex | undefined;
      this.sockets++;
      const over = this.begun(deviceId, () => {
        socket.destroy();
        server?.destroy();
        other?.destroy();
      });
      socket.once('close', () => {
        this.sockets--;
        server?.destroy();
        other?.destroy();
        over();
      });
      try {
        server = await connectLocal(this.port);
      } catch {
        return no(502);
      }
      if (socket.destroyed) return void server.destroy();
      const sent = httpRequest({ createConnection: () => server, method: 'GET', path, headers: { ...toServer(request.headersDistinct, this.port, origin), connection: 'Upgrade', upgrade: 'websocket' } });
      // One answer: what comes after it, such as the error of a connection that we end, says nothing.
      let isAnswered = false;
      const answered = (status?: number) => {
        clearTimeout(silent);
        if (status !== undefined && !isAnswered) no(status);
        isAnswered = true;
      };
      const silent = setTimeout(() => {
        answered(504);
        sent.destroy();
      }, LOCAL.answer);
      socket.once('close', () => clearTimeout(silent));
      sent.on('error', () => answered(502));
      sent.on('response', (answer) => {
        answered(answer.statusCode);
        server.destroy();
      });
      sent.on('upgrade', (answer, there, first) => {
        answered();
        other = there;
        there.on('error', () => there.destroy());
        const lines = Object.entries(fromServer(answer.headersDistinct, this.port, origin)).flatMap(([name, values]) => values.map((value) => `${name}: ${value}`));
        socket.write([`HTTP/1.1 101 Switching Protocols`, 'connection: Upgrade', 'upgrade: websocket', ...lines, '', ''].join('\r\n'), 'latin1');
        if (first.length) socket.write(first);
        if (head.length) there.write(head);
        there.once('close', () => socket.destroy());
        socket.pipe(there);
        there.pipe(socket);
      });
      sent.end();
    } catch (error) {
      logFault('passing a WebSocket on to localhost', error);
      socket.destroy();
    }
  }
}

/** What Tailscale says of who sent it, and takes out of what came in. An account stays the same over IPv4 and IPv6; a device without one keeps its address. */
function whereFrom(headers: IncomingMessage['headers']): string {
  const login = headers['tailscale-user-login'];
  return login ? `of ${String(login)}` : `at ${String(headers['x-forwarded-for'] ?? '')}`;
}

/** The ticket in the query, and the address without it. The rest stays as it was written. */
function withoutTicket(url: string): [ticket: string | null, path: string] {
  const at = url.indexOf('?');
  if (at < 0) return [null, url];
  const isTicket = (one: string) => one === TICKET || one.startsWith(`${TICKET}=`);
  const parts = url.slice(at + 1).split('&');
  const ticket = parts.find(isTicket)?.slice(TICKET.length + 1) ?? null;
  const rest = parts.filter((one) => !isTicket(one));
  return [ticket, url.slice(0, at) + (rest.length ? `?${rest.join('&')}` : '')];
}

/** What still comes of a request is not kept, and not waited for either. */
function dismiss(request: IncomingMessage, response: ServerResponse) {
  response.shouldKeepAlive = false;
  if (request.complete) return;
  request.resume();
  setTimeout(() => request.complete || request.destroy(), LAST_WORDS).unref();
}

function say(request: IncomingMessage, response: ServerResponse, status: number, words: string) {
  dismiss(request, response);
  response.writeHead(status, { ...HEADERS, 'content-type': 'text/plain; charset=utf-8' }).end(`${words}\n`);
}

/** A short page of our own, without a script. Nothing in it comes from outside but a number. */
function page(request: IncomingMessage, response: ServerResponse, status: number, title: string, words: string) {
  dismiss(request, response);
  const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>:root{color-scheme:light dark}body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem}</style><h1>${title}</h1><p>${words}</p></html>`;
  response.writeHead(status, { ...HEADERS, 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'", 'content-type': 'text/html; charset=utf-8' }).end(request.method === 'HEAD' ? undefined : html);
}
