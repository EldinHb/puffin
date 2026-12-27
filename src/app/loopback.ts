import { randomInt } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

// Where the browser of the user comes back after a sign-in: a port of this computer that nobody else can reach, for one
// sign-in. What came is looked at by the engine. Here nothing of it is kept or shown.

/** Those that the system gives to nobody by name. */
const [FIRST, LAST] = [49152, 65535];
const TRIES = 20;
/** In bytes, of an address with what the service adds. */
const LONGEST = 20_000;

const page = (title: string, text: string) => `<!doctype html><html lang="en"><meta charset="utf-8"><title>${title}</title><style>body{font:16px/1.5 system-ui;max-width:32em;margin:20vh auto;padding:0 1em;color-scheme:light dark}</style><h1>${title}</h1><p>${text}</p></html>`;
const BACK = page('Go back to Puffin', 'You can close this page. Puffin says whether you are signed in.');
const NOTHING = page('Nothing here', 'This is not the answer that Puffin waits for.');
/** The address of the page has the code in it, so nothing may read or keep it. */
const HEADERS = { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'", 'x-content-type-options': 'nosniff', connection: 'close' };

export interface Loopback {
  port: number;
  close(): void;
}

/** `isIt` gets the whole address, and says whether that was the answer. Anything else gets a page that says nothing. */
export async function listenFor(isIt: (address: string) => Promise<boolean>): Promise<Loopback> {
  for (let left = TRIES; ; left--) {
    const port = randomInt(FIRST, LAST + 1);
    // A browser can take "localhost" for either, so both or none: on the other one somebody else could listen.
    const servers = [server(port, isIt), server(port, isIt)] as const;
    const close = () => {
      for (const one of servers) {
        one.close();
        one.closeAllConnections();
      }
    };
    try {
      await listen(servers[0], port, '127.0.0.1');
      await listen(servers[1], port, '::1').catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'EADDRNOTAVAIL' && error.code !== 'EAFNOSUPPORT') throw error; // This computer has no IPv6.
      });
      return { port, close };
    } catch (error) {
      close();
      if (left <= 1) throw error;
    }
  }
}

const listen = (one: Server, port: number, host: string) =>
  new Promise<void>((resolve, reject) => {
    one.once('error', reject);
    one.listen({ port, host, exclusive: true }, () => {
      one.off('error', reject);
      one.on('error', () => {});
      resolve();
    });
  });

function server(port: number, isIt: (address: string) => Promise<boolean>): Server {
  const answer = async (request: IncomingMessage, response: ServerResponse) => {
    const { host = '' } = request.headers;
    // Another name can lead to this computer too, and then a page of somebody else asks.
    const isOurs = request.method === 'GET' && (host === `localhost:${port}` || host === `127.0.0.1:${port}`) && request.url!.startsWith('/');
    const isRight = isOurs && (await isIt(`http://${host}${request.url}`).catch(() => false));
    response.writeHead(isRight ? 200 : 404, HEADERS).end(isRight ? BACK : NOTHING);
  };
  return createServer({ maxHeaderSize: LONGEST, requestTimeout: 10_000, headersTimeout: 10_000 }, (request, response) => {
    request.resume();
    void answer(request, response);
  });
}
