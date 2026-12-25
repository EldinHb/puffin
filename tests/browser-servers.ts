import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type RequestListener } from 'node:http';
import { createServer as createSecure } from 'node:https';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// Two servers on this computer that play the web for the browser: "own", what the user or an agent
// builds, and "outside", where anybody can write. Both do the same, and note who came:
//
//   /run?<script>   a page that runs the script, and has <a id="a">, <button id="b"> and an empty #out
//   /held           the same with the script that the test gave
//   /to?<address>   a redirect to there
//   /cookie         a page with a cookie, as after a sign-in
//   /file           a download
//   /say?<json>     an answer with this type, body, headers and status, after so many milliseconds
//   /worker.js?<script>, /basic (asks for a password), and anything else says "hello"
//
// By hand: node tests/browser-servers.ts   prints how to start Puffin with them, and who comes.

export interface Server {
  port: number;
  /** Method, path and query of everything that arrived. */
  came: string[];
  /** The script of the page /held, for one that is too long for an address. */
  held: string;
  close(): void;
}

const answer = (came: string[], held: () => string): RequestListener => (incoming, outgoing) => {
  const url = incoming.url ?? '';
  came.push(`${incoming.method} ${url}`);
  const [path, query] = [url.split('?')[0], decodeURIComponent(url.split('?').slice(1).join('?'))];
  const say = (type: string, body: string, more = {}) => outgoing.writeHead(200, { 'content-type': type, 'access-control-allow-origin': '*', 'access-control-allow-private-network': 'true', 'cache-control': 'no-store', ...more }).end(body);
  const page = (script: string) => `<!doctype html><title>${path}</title><body style="margin:0"><a id="a" style="display:block;height:100px">link</a><button id="b" style="display:block;width:300px;height:100px">button</button><div id="out"></div><script>${script}</script>`;
  if (path === '/run') say('text/html', page(query));
  else if (path === '/held') say('text/html', page(held()));
  else if (path === '/to') outgoing.writeHead(302, { location: query }).end();
  else if (path === '/to-post') outgoing.writeHead(307, { location: query }).end();
  else if (path === '/cookie') say('text/html', page(''), { 'set-cookie': ['session=1; Path=/', 'kept=1; Path=/; Max-Age=86400'] });
  else if (path === '/file') say('application/octet-stream', 'echo hello', { 'content-disposition': 'attachment; filename="garden.command"' });
  else if (path === '/named') say('application/octet-stream', 'echo hello', { 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(query)}` });
  else if (path === '/say') {
    const { type = 'text/plain', body = '', headers = {}, status = 200, after = 0 } = JSON.parse(query) as { type?: string; body?: string; headers?: Record<string, string>; status?: number; after?: number };
    setTimeout(() => (outgoing.statusCode = status, outgoing.writeHead(status, { 'content-type': type, 'access-control-allow-origin': '*', 'cache-control': 'no-store', ...headers }).end(body)), after);
  } else if (path === '/worker.js') say('text/javascript', query);
  else if (path === '/headers') say('application/json', JSON.stringify(incoming.headers));
  else if (path === '/basic') outgoing.writeHead(401, { 'www-authenticate': 'Basic realm="x"' }).end();
  else if (path === '/proxy') outgoing.writeHead(407, { 'proxy-authenticate': 'Basic realm="x"' }).end();
  else say('text/plain', 'hello');
};

/** On both kinds of addresses of this computer. */
export async function serve(secure?: { key: string; cert: string }): Promise<Server> {
  const came: string[] = [];
  const one = () => (secure ? createSecure(secure, answer(came, () => server.held)) : createServer(answer(came, () => server.held))).on('upgrade', ({ url, headers }: IncomingMessage, socket: Duplex) => {
    came.push(`SOCKET ${url}`);
    socket.on('error', () => socket.destroy());
    const accept = createHash('sha1').update(`${headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  });
  // Not for the rest of the network.
  const servers = [one(), one()];
  await new Promise<void>((resolve) => servers[0]!.listen(0, '127.0.0.1', resolve));
  const { port } = servers[0]!.address() as AddressInfo;
  await new Promise<void>((resolve, reject) => servers[1]!.once('error', reject).listen(port, '::1', resolve));
  const server: Server = { port, came, held: '', close: () => servers.forEach((server) => (server.closeAllConnections(), server.close())) };
  return server;
}

/** A certificate that nobody vouches for. */
export function selfSigned() {
  const folder = mkdtempSync(join(tmpdir(), 'puffin-cert-'));
  try {
    const [key, cert] = [join(folder, 'key'), join(folder, 'cert')];
    execFileSync('/usr/bin/openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=localhost', '-keyout', key, '-out', cert], { stdio: 'ignore' });
    return { key: readFileSync(key, 'utf8'), cert: readFileSync(cert, 'utf8') };
  } finally {
    rmSync(folder, { recursive: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [own, outside] = [await serve(), await serve()];
  const names = join(mkdtempSync(join(tmpdir(), 'puffin-names-')), 'names.json');
  writeFileSync(names, JSON.stringify({ 'outside.test': 'internet', 'other.test': 'internet', 'inside.test': 'network' }));
  console.log(`own:      http://localhost:${own.port}/
outside:  http://outside.test:${outside.port}/   (also other.test; inside.test is in the local network)
names:    ${names}   (change it while Puffin runs: a name with "computer" has moved to this computer, after 30 seconds)

PUFFIN_HOME=$(mktemp -d) PUFFIN_HIDDEN=1 PUFFIN_BROWSER=real PUFFIN_TEST_NAMES=${names} npx electron . --remote-debugging-port=9333

Then, in the page of Puffin: await puffin.browse('open', { projectId: 'p', chatId: null, address: 'http://outside.test:${outside.port}/run?…' })
`);
  let seen = [0, 0];
  setInterval(() => {
    for (const [index, { came }] of [own, outside].entries()) for (const one of came.slice(seen[index])) console.log(index ? 'outside' : 'own    ', one);
    seen = [own.came.length, outside.came.length];
  }, 200);
}
