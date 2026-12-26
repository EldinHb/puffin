import { lookup as systemLookup } from 'node:dns';
import { request } from 'node:https';
import type { IncomingMessage } from 'node:http';
import type { LookupFunction } from 'node:net';
import type { CallParams, CallResult, core } from '../plugin-api/index.ts';
import { PRODUCT, ProblemError, visible } from '../protocol/index.ts';
import { reachOfAddress } from '../system/reach.ts';

// What a plugin from outside asks of a site. The engine asks it, so that the plugin itself never has a
// network: only sites that the user agreed to, only on the internet, and with nothing of the user in it.

type Asked = CallParams<typeof core, 'fetch'>;
type Answer = CallResult<typeof core, 'fetch'>;

/** How it gets there. Only tests have another one. */
export interface Way {
  lookup: typeof systemLookup;
  port: number;
  ca?: string;
  isPublic: (address: string) => boolean;
}
const REAL: Way = { lookup: systemLookup, port: 443, isPublic: (address) => reachOfAddress(address) === 'internet' };

const LONGEST = 20_000;
const MOST_BYTES = 5_000_000;
const MOST_REDIRECTS = 5;
/** Others could carry a sign-in, or change what the connection is for. */
const HEADER = /^(accept|accept-language|content-type|if-[a-z-]+|x-[a-z0-9-]+)$/;
/** Those that a proxy or server takes for something else than a word of the plugin. */
const NOT_HEADER = /^x-(forwarded|real|original|http-method|rewrite|host)/;

const no = (message: string, fix: string | null = 'Its author has to repair this.') => new ProblemError('no-access', message, fix);

/** `hosts` are the exact names that the user agreed to. */
export async function askSite(asked: Asked, hosts: ReadonlySet<string>, name: string, stopped: AbortSignal, way = REAL): Promise<Answer> {
  const headers = Object.entries(asked.headers).map(([key, value]) => [key.toLowerCase(), value] as const);
  for (const [key, value] of headers) {
    if (!HEADER.test(key) || NOT_HEADER.test(key)) throw no(`A plugin cannot send the header “${visible(key).slice(0, 60)}”.`);
    if (!/^[\t\x20-\x7e]*$/.test(value)) throw no(`The header “${key}” can only have plain letters.`);
  }
  const mayFollow = asked.method === 'GET' || asked.method === 'HEAD';
  if (mayFollow && asked.body !== null) throw no(`Nothing can be sent along with ${asked.method}.`);
  const late = AbortSignal.timeout(LONGEST);
  const signal = AbortSignal.any([stopped, late]);
  let url = checked(asked.url, hosts, name);
  try {
    for (let count = 0; ; count++) {
      const answer = await ask(url, asked, Object.fromEntries(headers), signal, way);
      const { location } = answer.headers;
      if (!mayFollow || location === undefined || ![301, 302, 303, 307, 308].includes(answer.status)) return answer;
      if (count === MOST_REDIRECTS) throw new ProblemError('command-failed', `${url.host} leads from one address to the next without end.`);
      const next = URL.canParse(location, url.href) ? new URL(location, url.href) : null;
      if (next?.hostname !== url.hostname) throw no(`${url.host} sends ${name} on to another site, and Puffin does not follow that.`, 'Its author can ask for that site in plugin.json, and then you decide.');
      url = checked(next.href, hosts, name);
    }
  } catch (error) {
    if (error instanceof ProblemError) throw error;
    if (late.aborted) throw new ProblemError('command-failed', `${url.host} did not answer in ${LONGEST / 1000} seconds.`, 'Try it again later.');
    if (stopped.aborted) throw new ProblemError('plugin-off', `${name} was turned off.`);
    throw new ProblemError('command-failed', `Puffin could not reach ${url.host}. ${visible((error as NodeJS.ErrnoException).code ?? (error as Error).message).slice(0, 100)}`, 'Look whether you are online.');
  }
}

/** Only https, on the usual port, on exactly one of these sites, and with no name or password in it. */
function checked(address: string, hosts: ReadonlySet<string>, name: string): URL {
  if (!URL.canParse(address)) throw no('This is no address of a site.');
  const url = new URL(address);
  if (url.protocol !== 'https:' || url.port !== '') throw no('A plugin can only use https, on the usual port.');
  if (url.username || url.password) throw no('There can be no name or password in the address.');
  if (!hosts.has(url.hostname)) throw no(`${name} did not ask for the site ${url.hostname}.`, 'Its author can ask for it in plugin.json, and then you decide.');
  return url;
}

const notPublic = (host: string) => no(`${host} leads into your own network or computer, so a plugin cannot use it.`, null);

function ask(url: URL, { method, body, as }: Asked, headers: Record<string, string>, signal: AbortSignal, way: Way): Promise<Answer> {
  // The name is looked up once, and the connection goes to what was looked at.
  const lookup: LookupFunction = (host, options, done) =>
    way.lookup(host, { ...options, all: true }, (error, all) => {
      if (error) return done(error, []);
      if (!all.length || !all.every(({ address }) => way.isPublic(address))) return done(notPublic(host), []);
      if (options.all) return done(null, all);
      done(null, all[0]!.address, all[0]!.family);
    });
  return new Promise((resolve, reject) => {
    // Without an agent: nothing is shared with another plugin, not even a connection.
    const going = request({ host: url.hostname, port: way.port, ca: way.ca, path: url.pathname + url.search, method, agent: false, lookup, signal, headers: { ...headers, 'user-agent': PRODUCT, 'accept-encoding': 'identity', ...(body !== null && { 'content-length': Buffer.byteLength(body) }) } }, (response) => {
      read(response, url, as).then(resolve, (error: Error) => {
        going.destroy();
        reject(error);
      });
    });
    going.on('socket', (socket) => socket.once('connect', () => {
      if (!socket.remoteAddress || !way.isPublic(socket.remoteAddress)) going.destroy(notPublic(url.hostname));
    }));
    going.on('error', reject);
    going.end(body ?? undefined);
  });
}

async function read(response: IncomingMessage, { host }: URL, as: Asked['as']): Promise<Answer> {
  const how = response.headers['content-encoding'];
  if (how && how !== 'identity') throw new ProblemError('command-failed', `${host} answered in a form that Puffin did not ask for.`);
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of response as AsyncIterable<Buffer>) {
    if ((size += part.length) > MOST_BYTES) throw new ProblemError('command-failed', `${host} answered with more than ${MOST_BYTES / 1_000_000} MB, and that is the most for a plugin.`);
    parts.push(part);
  }
  const headers = Object.entries(response.headers).flatMap(([key, value]) => (key === 'set-cookie' || value === undefined ? [] : [[key, String(value)] as const]));
  return { status: response.statusCode!, headers: Object.fromEntries(headers), body: Buffer.concat(parts).toString(as === 'text' ? 'utf8' : 'base64') };
}
