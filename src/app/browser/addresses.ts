import { isIP } from 'node:net';
import { ProblemError, type Reach } from '../../protocol/index.ts';
import { reachOfAddress } from '../../system/reach.ts';

// What an address is: a page on the internet, something in the user's own network, or this computer.

/** Lower case, without the brackets of IPv6 and the dot at the end. */
export const hostOf = (url: URL) => url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
export const portOf = (url: URL) => Number(url.port) || (/^(https|wss):$/.test(url.protocol) ? 443 : 80);

export const isLocalName = (host: string) => host === 'localhost' || host.endsWith('.localhost');

/** For a computer that cannot look names up by itself, behind the proxy of a company. */
export function reachOfName(host: string): Reach {
  if (isLocalName(host)) return 'computer';
  if (isIP(host)) return reachOfAddress(host);
  return !host.includes('.') || /\.(local|internal|intranet|lan|home|corp|private|home\.arpa)$/.test(host) ? 'network' : 'internet';
}

/** What the user typed. Puffin does not search, and opens nothing but web pages. */
export function typedAddress(text: string): string {
  const typed = text.trim();
  const notOne = () => new ProblemError('invalid', `“${typed.slice(0, 200)}” is not an address of a web page.`, 'Type one such as localhost:3000 or example.com.');
  if (!typed || /\s/.test(typed)) throw notOne();
  // `localhost:3000` looks as if “localhost” is the kind of address.
  const scheme = /^([a-z][a-z0-9+.-]*):(?!\d)/i.exec(typed)?.[1]?.toLowerCase();
  if (scheme && scheme !== 'http' && scheme !== 'https') throw new ProblemError('invalid', 'This browser only opens web pages, with http or https.', scheme === 'file' ? 'Files have their own tab.' : null);
  if (scheme) {
    if (!URL.canParse(typed)) throw notOne();
    return new URL(typed).href;
  }
  if (!URL.canParse(`http://${typed}`)) throw notOne();
  const url = new URL(`http://${typed}`);
  if (!url.hostname) throw notOne();
  return reachOfName(hostOf(url)) === 'internet' ? new URL(`https://${typed}`).href : url.href;
}

/** As the user sees it: without a name and password in it. */
export function shownAddress(address: string): string {
  if (!URL.canParse(address)) return '';
  const url = new URL(address);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
  url.username = url.password = '';
  return url.href;
}

/** In characters. */
const LONGEST_HOST = 60;

/** The host with its port, for a sentence. Of a long one the end stays, which says whose it is. Only whole parts go, as half of one could look like the name of another site. */
export function shownHost({ host }: URL): string {
  const parts = host.split('.');
  let from = 0;
  while (parts.length - from > 3 && parts.slice(from).join('.').length > LONGEST_HOST) from++;
  return `${from ? '….' : ''}${parts.slice(from).join('.')}`;
}
