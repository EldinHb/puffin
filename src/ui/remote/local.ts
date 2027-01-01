import { PRODUCT, toProblem, type Problem } from '../../protocol/index.ts';
import { request } from '../client.ts';
import { theMac } from '../lib/here.ts';
import { createStore } from '../lib/store.ts';
import { localServer } from './local-address.ts';

// From another device a server on localhost of the Mac can be opened as a real page, in a tab of the browser of the device.
// A browser only gives a new tab right at a click, and the address comes a moment later. So the click opens a tab with a
// small page of our own, which is led on when the address is there. Meanwhile a dialog says how it goes: it is what the
// user finds who comes back to Puffin.

/** Whether it can be offered here: only on a page from another device. */
export const canOpenOnDevice = (address: string) => Boolean(window.puffin.afar) && localServer(address) !== null;

export type Opening = { address: string; port: number } & (
  | { step: 'asking' }
  /** There is no tab to lead there, so the user taps once more. */
  | { step: 'ready'; link: string }
  /** That address was only good for a minute. */
  | { step: 'stale' }
  | { step: 'failed'; problem: Problem }
);

export const opening = createStore<Opening | null>(null);

/** Only what the last click asked for counts. */
let round = 0;
let tab: Window | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;

/** An address counts for 60 seconds. */
const GOOD = 55_000;
/** The app on another Mac takes a link to the user's own browser only within 5 seconds of a click. */
const FRESH = 4000;

function stop() {
  round++;
  clearTimeout(timer);
  tab?.close();
  tab = null;
}

/** Closes the dialog, and the tab that still waits. What the Mac was asked goes on: it can be for another device too. */
export function cancelOpening() {
  stop();
  opening.set(null);
}

/** Opens the page for the user. Only right at a click, or a key that does the same. */
export function openOnDevice(address: string) {
  const server = localServer(address);
  if (!server) return;
  stop();
  const mine = round;
  const { port } = server;
  const isInApp = window.puffin.afar!.isInApp;
  // Null in the app, which has links of its own, and where the browser keeps tabs away.
  const own = isInApp ? null : window.open('', '_blank');
  if (own) waitIn(own, port);
  tab = own;
  const began = Date.now();
  opening.set({ address, port, step: 'asking' });
  request('openLocal', server).then(
    ({ address: link }) => {
      if (mine !== round) return;
      tab = null;
      if (own && !own.closed) {
        own.location.replace(link);
        return opening.set(null);
      }
      if (isInApp && Date.now() - began < FRESH) {
        void window.puffin.openLink(link);
        return opening.set(null);
      }
      opening.set({ address, port, step: 'ready', link });
      timer = setTimeout(() => opening.set({ address, port, step: 'stale' }), GOOD);
    },
    (error: unknown) => {
      if (mine !== round) return;
      // Back to Puffin, which says why.
      stop();
      opening.set({ address, port, step: 'failed', problem: toProblem(error) });
    },
  );
}

/** What stands in the new tab until the page is there. Nothing of it can reach back to Puffin. */
function waitIn(own: Window, port: number) {
  own.opener = null;
  const { document } = own;
  document.title = `Opening localhost:${port}`;
  const meta = (name: string, content: string) => document.head.append(Object.assign(document.createElement('meta'), { name, content }));
  meta('viewport', 'width=device-width, initial-scale=1');
  meta('color-scheme', 'light dark');
  meta('referrer', 'no-referrer');
  const main = document.createElement('main');
  const line = (text: string) => main.append(Object.assign(document.createElement('p'), { textContent: text }));
  line(`Opening the page on ${theMac()}…`);
  line(`If this stays, go back to ${PRODUCT}.`);
  main.setAttribute('role', 'status');
  main.style.cssText = 'margin: 20vh 24px; font: 16px/1.5 system-ui, sans-serif; text-align: center';
  document.body.append(main);
}
