// Which addresses are of the Mac itself, for a page on another device.

/** The Mac itself. Servers also print `0.0.0.0` and `[::]` when they listen everywhere, and those answer on localhost too. */
const THIS_MAC = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])$/;

/** Whether only the Mac has what is at this name, also under a name of its own such as `shop.localhost`. */
export const isOnMac = (hostname: string) => THIS_MAC.test(hostname) || hostname.endsWith('.localhost');

/** What of an address is such a server: its port, and where to go there. Null for any other address. */
export function localServer(address: string): { port: number; path: string } | null {
  if (!URL.canParse(address)) return null;
  const { protocol, hostname, port, pathname, search, hash } = new URL(address);
  if (protocol !== 'http:' || !THIS_MAC.test(hostname)) return null;
  return { port: Number(port || 80), path: `${pathname}${search}${hash}` };
}
