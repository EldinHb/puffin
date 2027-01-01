import { LOCAL, useAway } from '../components/Waits.tsx';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { toProblem, type Device, type Problem } from '../../protocol/index.ts';
import { Notice } from '../chat/Notice.tsx';
import { request, useEngine } from '../client.ts';
import { theMac } from '../lib/here.ts';
import { useIsPast } from '../lib/useNow.ts';
import { Confirm } from '../shell/Confirm.tsx';
import { useCopy } from '../shell/copy.ts';
import { say, showSnack } from '../shell/state.ts';
import { isAdding } from './adding.ts';
import { Qr } from './Qr.tsx';
import { canAll } from './words.ts';

type Code = { code: string; link: string; endsAt: number } | { problem: Problem } | null;

/**
 * A code that lets a new device in, for as long as this is open: it is never kept, and it ends when this closes.
 * `onRemove` asks about a device that just came, which was not the user's.
 */
export function AddDevice({ onClose, onRemove }: { onClose: () => void; onRemove: (device: Device) => void }) {
  const devices = useEngine((state) => state.remote.devices);
  const pairingEndsAt = useEngine((state) => state.remote.pairingEndsAt);
  const [before] = useState(() => new Set(devices.map(({ id }) => id)));
  const [code, setCode] = useState<Code>(null);
  const [tries, setTries] = useState(0);
  const safe = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let isGone = false;
    let ours: { code: string; endsAt: number } | null = null;
    request('startPairing', {}).then(
      (given) => !isGone && ((ours = given), setCode(given)),
      (error: unknown) => !isGone && setCode({ problem: toProblem(error) }),
    );
    return () => {
      isGone = true;
      // With its code, so that an old dialog cannot end a newer one. A code that is still being made is the one of this connection.
      request('cancelPairing', ours ? { code: ours.code } : {}).catch(() => {});
    };
  }, [tries]);

  useEffect(() => {
    isAdding.set(true);
    return () => isAdding.set(false);
  }, []);

  const came = devices.find(({ id }) => !before.has(id));
  const ready = code && 'code' in code ? code : null;
  // The clock of this device can be off, so a code that the engine ended shortly before its time counts as over too.
  const isPast = useIsPast(ready?.endsAt);
  const isNearly = useIsPast(ready ? ready.endsAt - 5000 : undefined);
  const isOver = isPast || (pairingEndsAt === null && isNearly);
  // The engine ends it with the connection that asked for it, and cannot say so any more.
  const isAway = useAway();
  const ended = came || (!ready && !(isAway && code === null)) ? null : isAway ? 'This code stopped, because the connection broke. You can make a new one as soon as it is back.' : !ready ? null : isOver ? 'This code is over. It worked for 5 minutes.' : pairingEndsAt === null ? 'This code stopped: it was typed wrong too often, a device was removed, the address changed, or the connection broke.' : pairingEndsAt !== ready.endsAt ? 'A newer code was made in another window.' : null;
  const kind = came ? 'came' : ended ? 'ended' : code === null ? 'making' : ready ? 'ready' : 'failed';

  useLayoutEffect(() => safe.current?.focus(), [kind]);
  const newcomer = came?.name;
  useEffect(() => {
    if (ended) say(ended);
    if (newcomer) say(`“${newcomer}” is added`);
  }, [ended, newcomer]);

  const again = () => {
    setCode(null);
    setTries((count) => count + 1);
  };

  const cancel = (
    <button {...LOCAL} key="cancel" type="button" className="text" ref={kind === 'making' || kind === 'ready' ? safe : undefined} onClick={onClose}>
      Cancel
    </button>
  );

  return (
    <Confirm
      className="pairing"
      title={came ? `“${came.name}” is added` : 'Add a device'}
      safe={safe}
      onClose={onClose}
      buttons={
        came ? (
          <>
            <button type="button" className="text" onClick={() => onRemove(came)}>
              Remove it
            </button>
            <button {...LOCAL} key="done" type="button" className="filled" ref={safe} onClick={onClose}>
              Done
            </button>
          </>
        ) : ended || kind === 'failed' ? (
          <>
            {cancel}
            <button key="again" type="button" className="filled" ref={safe} onClick={again}>
              {ended ? 'New code' : 'Try again'}
            </button>
          </>
        ) : (
          cancel
        )
      }
    >
      {came ? (
        <p>It can now do everything that you can do here. Is it not yours? Remove it at once.</p>
      ) : ended ? (
        <p>{ended}</p>
      ) : code === null ? (
        <div className="pairwait" role="status" aria-label="Making a code">
          <span className="mark on bare" aria-hidden="true" />
        </div>
      ) : 'problem' in code ? (
        <Notice problem={code.problem} />
      ) : (
        <Ready {...code} host={new URL(code.link).host} />
      )}
    </Confirm>
  );
}

function Ready({ code, link, endsAt, host }: { code: string; link: string; endsAt: number; host: string }) {
  const [isCopied, copy] = useCopy(link);
  const spelled = code.split('-').map((part) => [...part].join(' ')).join(', ');
  return (
    <>
      <div className="pairgrid">
        <Qr text={link} />
        <ol>
          <li>Turn on Tailscale there, in the same network as {theMac()}.</li>
          <li>
            Scan this with its camera. Or open <b>{host}</b> there and type
            <span className="paircode" role="text" aria-label={`Code: ${spelled}`}>
              {code}
            </span>
          </li>
          <li>Give the device a name there.</li>
        </ol>
      </div>
      <div className="pairlink">
        <code>{link}</code>
        <button
          type="button"
          className="tonal"
          onClick={() => {
            copy();
            showSnack('Copied');
          }}
        >
          {isCopied ? 'Copied' : 'Copy the link'}
        </button>
      </div>
      <p className="dim">
        For Puffin on another Mac: choose “Connect to another Puffin” there, and paste this link. The link and the code work once, until {new Date(endsAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}, and only while this is open.
      </p>
      <p>
        <b>{canAll()}</b> Keep the link and the code to yourself.
      </p>
    </>
  );
}
