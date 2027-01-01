import { forgetPageSaves, forgetRemoved, isStillOwn, keepDevice } from '../ui/lib/saved.ts';
import { storageAllows } from './storage.ts';
import type { Socket } from './link.ts';
import { z } from 'zod';
import { PROOF_HEADER, REMOTE_PATHS, SOCKET_NAME, type Me } from '../protocol/index.ts';
import { makeBridge } from './bridge.ts';
import { uploading } from './files.ts';
import { proof } from './proof.ts';

// The start of the page that the engine serves to other devices. Who is paired gets Puffin, with a bridge to the engine
// that has to be there before anything of it is loaded. Anybody else gets the page that pairs.

z.config({ jitless: true }); // The page may not make code from text, and zod would try.

const REMOVED = 'puffin-removed';
const RELOADED = 'puffin-reloaded';
/** A page that was loaded again this short a time ago would only do it over and over. In milliseconds. */
const LOOP = 60_000;
const NO_ANSWER = 5000;

/** A file that is dropped beside what takes it would make the browser open it, and leave Puffin. */
function keepDropsHere() {
  const keep = (event: DragEvent) => event.dataTransfer?.types.includes('Files') && event.preventDefault();
  addEventListener('dragover', keep);
  addEventListener('drop', keep);
}

/** Null when nobody answers, and false when this device is not paired. */
async function askWho(): Promise<Me | false | null> {
  try {
    const response = await fetch(REMOTE_PATHS.me, { headers: { [PROOF_HEADER]: proof() }, signal: AbortSignal.timeout(15_000), cache: 'no-store' });
    if (response.status === 401) return false;
    const reply = (await response.json()) as { ok: boolean; value: Me };
    return reply.ok ? reply.value : null;
  } catch {
    return null;
  }
}

/** Loading again only helps when this page is older than the engine, and is not to be done under somebody's hands. */
function reload(): 'loading' | 'waits' | 'tried' {
  const before = Number(sessionStorage.getItem(RELOADED));
  if (Date.now() - before < LOOP) return 'tried';
  const at = document.activeElement;
  if (uploading() || ((at instanceof HTMLTextAreaElement || at instanceof HTMLInputElement) && at.value)) return 'waits';
  sessionStorage.setItem(RELOADED, String(Date.now()));
  location.reload();
  return 'loading';
}

async function start(): Promise<void> {
  if ((window as { puffinTooOld?: boolean }).puffinTooOld) return; // old.js says so on the page.
  if (!storageAllows('reading')) {
    const { showNoStorage } = await import('./pair.ts');
    return showNoStorage();
  }
  const asked = proof();
  const me = await askWho();
  if (me === null) {
    const { showNoAnswer } = await import('./pair.ts');
    showNoAnswer();
    setTimeout(() => location.reload(), NO_ANSWER);
    return;
  }
  if (me === false) {
    // Another tab added this browser while the answer was on its way, so it is about what was there before.
    if (proof() !== asked) return start();
    // What this device kept of a Puffin that removed it goes too. The flag has the name of that computer. Without the flag
    // the proof tells: it is there from pairing until a removal. Without that one nobody removed this device: its browser
    // emptied the storage, and what is in it was saved after that, when the page closed.
    const removedBy = sessionStorage.getItem(REMOVED);
    const wasRemoved = removedBy !== null || proof() !== '';
    forgetPageSaves();
    sessionStorage.removeItem(REMOVED);
    const { showPairing, showRemoved } = await import('./pair.ts');
    // Who comes with a new link knows why, and goes on to use it.
    return wasRemoved && !location.hash ? showRemoved(removedBy) : showPairing();
  }
  // A link with a code that this device did not need. It stays good for another one.
  if (location.hash) history.replaceState(null, '', location.pathname);
  document.title = `${me.computer}: Puffin`;
  sessionStorage.removeItem(REMOVED); // Of a tab that heard of a removal after the browser was added again.
  try {
    keepDevice(me.deviceId);
  } catch {
    // Full. Then only a tab that slept through a removal cannot tell that it did.
  }
  window.puffin = makeBridge(me, {
    open: () => new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${REMOTE_PATHS.socket}`, [SOCKET_NAME, proof() || 'none']) as unknown as Socket,
    isSame: isStillOwn,
    isPaired: async () => {
      const now = await askWho();
      return now === null ? null : now !== false;
    },
    // The page starts again, so that nothing of it keeps what it has, and then it shows why.
    removed: () => {
      // At once: the new load can fail, and then nothing else would come to do it.
      forgetRemoved(me.deviceId);
      sessionStorage.setItem(REMOVED, me.computer);
      location.reload();
    },
    reload,
  });
  keepDropsHere();
  await import('../ui/main.tsx');
}

void start();
