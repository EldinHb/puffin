import { BlockList, isIPv6 } from 'node:net';
import { bySystem, Door, type LookUp } from '../browser/door.ts';

// The way from a window to the Puffin on another Mac. Chromium in this app looks up no names, because a page in the browser of a project could put data in
// one. So these windows have a door of their own, as each project has: it looks up the name of that one Mac, and leads nowhere else. It goes past the proxy
// of a company, which does not know the names of Tailscale.

/** What Tailscale gives the computers of its networks, and nobody else. */
const TAILSCALE = new BlockList();
TAILSCALE.addSubnet('100.64.0.0', 10, 'ipv4');
TAILSCALE.addSubnet('fd7a:115c:a1e0::', 48, 'ipv6');

/**
 * Of all that a name leads to, only what is inside of Tailscale. The same name can also lead to the internet, when it is open to all with Funnel, and
 * a DNS that lies can name anything. Whoever is there could have a right certificate, so that alone is not enough.
 */
export const inTailscale = (lookUp: LookUp): LookUp => async (host) => {
  const found = (await lookUp(host)).filter(({ address }) => TAILSCALE.check(address, isIPv6(address) ? 'ipv6' : 'ipv4'));
  if (!found.length) throw new Error(`${host} is not in Tailscale.`);
  return found;
};

/** A name of Tailscale never means this computer. Only in a test the other Puffin is here. */
export function doorTo(address: string, lookUp: LookUp = bySystem): Door {
  const url = new URL(address);
  const isThere = url.protocol === 'https:' && url.hostname.endsWith('.ts.net');
  const door = new Door(undefined, inTailscale(lookUp));
  door.admit(url, isThere ? 'network' : 'computer');
  return door;
}
