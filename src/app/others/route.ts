import { net, session, type AuthInfo, type Session } from 'electron';
import { ports } from '../../platform/index.ts';
import { REMOTE_PATHS } from '../../protocol/index.ts';
import type { Door } from '../browser/door.ts';
import { doorTo } from './door-to.ts';

// The session of a window to another Mac goes through a door of its own.

/** Where Electron keeps what each of them has, such as the cookie of pairing. */
export const PREFIX = 'other-';
/** Of an answer to who we are there. Anybody can be there, and send more. */
const LONGEST_ANSWER = 10_000;

export const sessionOf = (id: string) => session.fromPartition(`persist:${PREFIX}${id}`);

export class Route {
  private constructor(
    private readonly session: Session,
    private readonly door: Door,
    private readonly address: string,
  ) {}

  static async open(id: string, address: string): Promise<Route> {
    const own = sessionOf(id);
    const door = doorTo(address);
    await own.setProxy({ mode: 'fixed_servers', proxyRules: `${ports.local}:${await door.listen()}`, proxyBypassRules: '<-loopback>' });
    return new Route(own, door, address);
  }

  close = () => this.door.close();

  /** What the door wants to hear, and null for a question of anybody else. */
  keysFor = ({ isProxy, host, port }: AuthInfo): [string, string] | null => (isProxy && host === ports.local && port === this.door.port ? [this.door.user, this.door.password] : null);

  /** Asks there about this Mac, with the cookie of its page. Fails when nobody answers in time, or without a right certificate. */
  askMe(method: 'GET' | 'DELETE', longest: number): Promise<{ status: number; text: string }> {
    return new Promise((resolve, reject) => {
      const request = net.request({ url: `${this.address}${REMOTE_PATHS.me}`, method, session: this.session, useSessionCookies: true, redirect: 'error', cache: 'no-store', headers: method === 'GET' ? {} : { origin: this.address } });
      const fail = (error: Error) => {
        clearTimeout(timer);
        reject(error);
      };
      const timer = setTimeout(() => {
        request.abort();
        fail(new Error('It took too long.'));
      }, longest);
      request.on('login', (about, answer) => answer(...(this.keysFor(about) ?? [])));
      request.on('error', fail);
      request.on('response', (response) => {
        const pieces: Buffer[] = [];
        let size = 0;
        const done = () => {
          clearTimeout(timer);
          resolve({ status: response.statusCode, text: Buffer.concat(pieces).toString('utf8') });
        };
        response.on('error', fail);
        response.on('data', (piece) => {
          pieces.push(piece);
          if ((size += piece.length) <= LONGEST_ANSWER) return;
          done();
          request.abort();
        });
        response.on('end', done);
      });
      request.end();
    });
  }
}
