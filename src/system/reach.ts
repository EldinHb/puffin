import { BlockList, isIP } from 'node:net';
import { networkInterfaces } from 'node:os';
import type { Reach } from '../protocol/index.ts';

// Where an address leads: to the internet, something in the user's own network, or this computer.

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
