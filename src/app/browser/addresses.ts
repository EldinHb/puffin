import { BlockList, isIP } from 'node:net';
import { networkInterfaces } from 'node:os';
import { ProblemError, type Reach } from '../../protocol/index.ts';

// What an address is: a page on the internet, something in the user's own network, or this computer.

const ORDER: Reach[] = ['internet', 'network', 'computer'];
export const isNearer = (one: Reach, than: Reach) => ORDER.indexOf(one) > ORDER.indexOf(than);
export const nearest = (all: Reach[]) => all.reduce((a, b) => (isNearer(b, a) ? b : a), 'internet');
export const farthest = (all: Reach[]) => all.reduce((a, b) => (isNearer(a, b) ? b : a), 'computer');

function list(...ranges: string[]) {
  const all = new BlockList();
  for (const range of ranges) {
    const [address, bits] = range.split('/') as [string, string];
    all.addSubnet(address, Number(bits), address.includes(':') ? 'ipv6' : 'ipv4');
  }
  return all;
}

const COMPUTER = list('127.0.0.0/8', '0.0.0.0/8', '::1/128', '::/128');
/** Everything else that is not on the internet: private, link-local with the data of a cloud computer, shared, test, multicast and reserved. */
const NETWORK = list(
  '10.0.0.0/8', '100.64.0.0/10', '169.254.0.0/16', '172.16.0.0/12', '192.0.0.0/24', '192.0.2.0/24', '192.168.0.0/16', '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/4', '240.0.0.0/4',
  'fc00::/7', 'fe80::/10', 'fec0::/10', 'ff00::/8', '100::/64', '2001:db8::/32',
);
/** An IPv4 address inside one of IPv6: mapped, compatible, and through a translator (NAT64 and 6to4). */
const HOLDS_IPV4 = list('::ffff:0:0/96', '::/96', '64:ff9b::/96', '64:ff9b:1::/48', '2002::/16');

/** The eight groups of an address of IPv6. */
function groupsOf(address: string): number[] {
  const text = new URL(`http://[${address.split('%')[0]}]`).hostname.slice(1, -1); // Always without dots.
  const [before, after] = text.split('::').map((half) => (half ? half.split(':').map((group) => parseInt(group, 16)) : []));
  return after ? [...before!, ...Array<number>(8 - before!.length - after.length).fill(0), ...after] : before!;
}

/** Of the address itself, and not of a name. */
export function reachOfAddress(address: string): Reach {
  const kind = isIP(address) === 6 ? 'ipv6' : 'ipv4';
  const bare = address.split('%')[0]!;
  if (COMPUTER.check(bare, kind)) return 'computer';
  if (Object.values(networkInterfaces()).some((all) => all?.some((one) => one.address === bare))) return 'computer';
  if (kind === 'ipv6' && HOLDS_IPV4.check(bare, 'ipv6')) {
    const groups = groupsOf(bare);
    const [high, low] = (groups[0] === 0x2002 ? groups.slice(1, 3) : groups.slice(6)) as [number, number];
    return nearest([reachOfAddress([high >> 8, high & 255, low >> 8, low & 255].join('.')), groups[0] === 0x64 && groups[2] === 1 ? 'network' : 'internet']);
  }
  return NETWORK.check(bare, kind) ? 'network' : 'internet';
}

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
