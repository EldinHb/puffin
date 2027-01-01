import { useEffect, useRef } from 'react';
import { LOCAL, useAway } from '../components/Waits.tsx';
import { Icon } from '../components/Icon.tsx';
import { WorkingMark } from '../components/Mark.tsx';
import { theMac } from '../lib/here.ts';
import { useStore } from '../lib/store.ts';
import { Confirm } from '../shell/Confirm.tsx';
import { cancelOpening, opening, openOnDevice, type Opening } from './local.ts';

/** How it goes with a page that is being opened on this device, until it is there. */
export function OpeningPage() {
  const now = useStore(opening);
  return now && <Dialog key={now.address} now={now} />;
}

function Dialog({ now }: { now: Opening }) {
  const { address, port, step } = now;
  const away = useAway();
  const close = useRef<HTMLButtonElement>(null);
  const go = useRef<HTMLButtonElement>(null);
  // To what can be done now, when that just came.
  useEffect(() => (go.current ?? close.current)?.focus(), [step]);
  const server = `localhost:${port}`;
  const title = step === 'failed' ? `Cannot open ${server}` : step === 'asking' ? `Opening ${server}` : `Open ${server}`;
  return (
    <Confirm
      title={title}
      safe={close}
      onClose={cancelOpening}
      buttons={
        <>
          <button {...LOCAL} ref={close} type="button" className="text" onClick={cancelOpening}>
            Close
          </button>
          {step === 'ready' && (
            <button
              ref={go}
              type="button"
              className="filled"
              onClick={() => {
                void window.puffin.openLink(now.link);
                cancelOpening();
              }}
            >
              <Icon name="open_in_new" /> Open the page
            </button>
          )}
          {(step === 'stale' || step === 'failed') && (
            <button ref={go} type="button" className="filled" aria-disabled={away || undefined} onClick={() => !away && openOnDevice(address)}>
              Try again
            </button>
          )}
        </>
      }
    >
      <div role={step === 'failed' ? 'alert' : 'status'}>
        {step === 'asking' && (
          <>
            <p className="opening">
              <WorkingMark />
              <span>Opening the page on {theMac()}…</span>
            </p>
            <p className="dim">The first time this can take a minute or two.</p>
            <p className="dim">
              Closing this does not stop it: {server} can still become open to your devices. You can close it in Settings, Remote.
            </p>
          </>
        )}
        {step === 'ready' && (
          <>
            <p>The page is ready. It opens in a new tab of your browser.</p>
            <p className="dim">A page that itself calls another port of localhost does not find it from here.</p>
          </>
        )}
        {step === 'stale' && <p>The address was only good for a minute.</p>}
        {step === 'failed' &&
          (now.problem.code === 'not-found' ? (
            <>
              <p>
                Nothing on {theMac()} answers on port {port}.
              </p>
              <p>Start the server there, then try again.</p>
            </>
          ) : now.problem.code === 'offline' ? (
            <p>There is no connection to {theMac()} now. Try again when it is back.</p>
          ) : (
            <>
              <p>{now.problem.message}</p>
              {now.problem.fix && <p>{now.problem.fix}</p>}
            </>
          ))}
      </div>
    </Confirm>
  );
}
