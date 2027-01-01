import type { KeyboardEvent, MouseEvent } from 'react';
import { savedStore } from '../lib/saved.ts';
import { canBrowse, openAddress, originsNearby } from '../plugins/browser/pages.ts';
import { canOpenOnDevice, openOnDevice } from '../remote/local.ts';
import { isOnMac } from '../remote/local-address.ts';
import { copyText } from './copy.ts';
import { openMenu, type MenuItem } from './state.ts';

// Links to the web, wherever they stand: in a chat, on a card or in a terminal.

export type LinkPlace = 'puffin' | 'own';

/** Where a click opens them. */
export const linksOpenIn = savedStore<LinkPlace>('links', 'puffin', (saved) => (saved === 'puffin' || saved === 'own' ? saved : null));

/** From another device localhost in the user's own browser would be the device itself: there it is the page of the Mac. */
const openInOwn = (address: string) => (canOpenOnDevice(address) ? openOnDevice(address) : void window.puffin.openLink(address));

/** The project whose browser shows it, as a page of the user alone. Null when only the user's own browser can. */
const projectFor = (address: string) => (/^https?:/i.test(address) && isForPuffin(address) && canBrowse() ? (originsNearby().at(-1)?.projectId ?? null) : null);

/** From another device only a page that the Mac alone has: the rest opens here, where the user is signed in. */
const isForPuffin = (address: string) => !window.puffin.afar || (URL.canParse(address) && isOnMac(new URL(address).hostname));

/** Only after a click, or a key that does the same. With `isOwn` always in the user's own browser. */
export function openLink(address: string, { isOwn = linksOpenIn.get() === 'own' } = {}) {
  const projectId = isOwn ? null : projectFor(address);
  if (projectId === null) openInOwn(address);
  else void openAddress(address, projectId);
}

export function openLinkMenu(anchor: HTMLElement, address: string, at?: { x: number; y: number }) {
  const projectId = projectFor(address);
  const isMail = /^mailto:/i.test(address);
  const items: MenuItem[] = [
    ...(projectId === null ? [] : [{ text: 'Open in Puffin', run: () => void openAddress(address, projectId) }]),
    { text: isMail ? 'Write in your mail program' : canOpenOnDevice(address) ? 'Open on this device' : 'Open in your own browser', run: () => openInOwn(address) },
    { text: isMail ? 'Copy the address' : 'Copy the link', run: () => void copyText(isMail ? address.replace(/^mailto:/i, '') : address) },
  ];
  openMenu(anchor, 'Link', items, at);
}

/** What makes an element a link: a click, Command and a click for the user's own browser, and a menu. */
export const linkProps = (address: string) => ({
  onClick(event: MouseEvent<HTMLElement>) {
    event.preventDefault();
    if (event.metaKey) openLink(address, { isOwn: true });
    else openLink(address);
  },
  onContextMenu(event: MouseEvent<HTMLElement>) {
    event.preventDefault();
    event.stopPropagation();
    openLinkMenu(event.currentTarget, address);
  },
  onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (!event.shiftKey || event.key !== 'F10') return;
    event.preventDefault();
    openLinkMenu(event.currentTarget, address);
  },
});
