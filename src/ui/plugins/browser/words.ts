import type { Page } from '../../../protocol/index.ts';

/** The host of an address, with its port when that is not the usual one. */
export const siteOf = (address: string) => (URL.canParse(address) ? new URL(address).host : '');

/** For its tab. The title is written by the page. */
export const nameOfPage = (page: Partial<Pick<Page, 'title' | 'address'>> | null) => page?.title || siteOf(page?.address ?? '') || 'Browser';

/** The port of a server on this computer. Null for a page from elsewhere. */
export function portOf({ address, reach }: Pick<Page, 'address' | 'reach'>): number | null {
  if (reach !== 'computer' || !URL.canParse(address)) return null;
  const { port, protocol } = new URL(address);
  return Number(port) || (protocol === 'https:' ? 443 : 80);
}
