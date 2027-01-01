import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Problem } from '../../protocol/index.ts';
import { useEngine } from '../client.ts';
import { Icon } from '../components/Icon.tsx';
import { inbox } from '../inbox/inbox.ts';
import { macName } from '../lib/here.ts';
import { useStore } from '../lib/store.ts';

// What only a page from another device shows: which Mac it is, and what keeps it from that Mac.

/** From here on "does not answer" also says why that may be. In milliseconds. */
const LONG = 30_000;

/** The name of the tab of the browser says which Mac it is, with how much waits for the user. */
export function useTabTitle() {
  const mac = macName();
  const count = useStore(inbox, (now) => now.count);
  useEffect(() => {
    if (mac) document.title = `${count ? `(${count}) ` : ''}${mac}: Puffin`;
  }, [count, mac]);
}

/** In the title bar. */
export function WhichMac() {
  const mac = macName()!;
  useTabTitle();
  return (
    <span className="whichmac" data-tip={mac}>
      <Icon name="laptop_mac" />
      <span>{mac}</span>
    </span>
  );
}

/** Why there is no connection, as one line, with what the user can do about it. */
export function AwayLine({ look, problem }: { look: string; problem: Problem | null }) {
  const mac = macName()!;
  const [isLong, setLong] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLong(true), LONG);
    return () => clearTimeout(timer);
  }, []);
  const { text, action } = said(mac, problem, isLong);
  return (
    <p className={look} data-tip={text}>
      <Icon name="cloud_off" />
      <span>{text}</span>
      {action === 'try' && (
        <button type="button" className="text" onClick={() => window.puffin.afar!.retry()}>
          Try now
        </button>
      )}
      {action === 'load' && (
        <button type="button" className="text" onClick={() => location.reload()}>
          Load again
        </button>
      )}
    </p>
  );
}

function said(mac: string, problem: Problem | null, isLong: boolean): { text: string; action?: 'try' | 'load' } {
  if (!problem) {
    if (!navigator.onLine) return { text: 'No network on this device. Puffin goes on when it is back.' };
    return { text: `${mac} does not answer. ${isLong ? 'It may be asleep, or Tailscale is off on this device.' : 'Puffin keeps trying.'}`, action: 'try' };
  }
  switch (problem.code) {
    case 'page-outdated':
      return { text: `${problem.message} ${problem.fix}`, action: 'load' };
    case 'other-version':
      return { text: `${problem.message} ${problem.fix}` };
    case 'data-damaged':
      return { text: `${mac} needs you there: its data is damaged. Open Puffin on ${mac} to repair it.` };
    case 'engine-hangs':
      return { text: `${mac} needs you there: Puffin hangs on it. Open Puffin on ${mac} to restart it.` };
    default:
      return { text: [problem.message, problem.fix].filter(Boolean).join(' '), action: 'try' };
  }
}

/** Somebody turned remote use off on the Mac. Nothing of the window can be used then, and what was typed stays. */
export function RemoteOff() {
  const isOff = useEngine((state) => state.problem?.code === 'remote-off');
  return isOff ? <Cover /> : null;
}

function Cover() {
  const mac = macName()!;
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const own = dialog.current!;
    own.showModal();
    return () => own.close();
  }, []);
  return (
    // The browser closes a dialog on a second Escape whatever the page says, so it is opened again.
    <dialog ref={dialog} className="remoteoff" aria-labelledby="remoteoff-title" onCancel={(event) => event.preventDefault()} onClose={(event) => event.currentTarget.isConnected && event.currentTarget.showModal()}>
      <h2 id="remoteoff-title">Remote is off on {mac}</h2>
      <p>Somebody turned it off there. This page goes on by itself when it is on again. What you typed is still here.</p>
    </dialog>
  );
}
