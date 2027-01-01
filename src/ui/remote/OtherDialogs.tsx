import { useRef, useState, type FormEvent } from 'react';
import type { Other, Problem } from '../../protocol/index.ts';
import { Notice } from '../chat/Notice.tsx';
import { useStore } from '../lib/store.ts';
import { Confirm } from '../shell/Confirm.tsx';
import { say, showSnack } from '../shell/state.ts';
import { asked } from './others.ts';

export function OtherDialogs() {
  const what = useStore(asked);
  if (what === null) return null;
  return what === 'connect' ? <Connect /> : <Forget other={what.forget} />;
}

const close = () => asked.set(null);

/** Only the link or address: codes and names are for the page of the other Mac, which opens in its own window. */
function Connect() {
  const field = useRef<HTMLInputElement>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [isBusy, setBusy] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (isBusy) return;
    setBusy(true);
    setProblem(null);
    const reply = await window.puffin.addOther(field.current!.value);
    setBusy(false);
    if (reply.ok) return close();
    setProblem(reply.problem);
    field.current!.focus();
  };
  return (
    <Confirm
      title="Connect to another Puffin"
      safe={field}
      onClose={close}
      buttons={
        <>
          <button type="button" className="text" onClick={close}>
            Cancel
          </button>
          <button type="submit" form="connect" className="filled" aria-disabled={isBusy || undefined}>
            Connect
          </button>
        </>
      }
    >
      <p>On the other Mac, open Settings, Remote, and choose “Add a device”. Copy the link there, and paste it here.</p>
      <form id="connect" onSubmit={(event) => void submit(event)}>
        <label className="labelled">
          Link or address
          <input ref={field} className="input" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} placeholder="https://name-of-the-mac.your-network.ts.net" aria-invalid={problem !== null || undefined} aria-describedby={problem ? 'connect-problem' : undefined} />
        </label>
        <div id="connect-problem">{problem && <Notice problem={problem} />}</div>
      </form>
    </Confirm>
  );
}

function Forget({ other: { id, name } }: { other: Other }) {
  const cancel = useRef<HTMLButtonElement>(null);
  const forget = async () => {
    close();
    const reply = await window.puffin.forgetOther(id);
    if (!reply.ok) return showSnack([reply.problem.message, reply.problem.fix].filter(Boolean).join(' '));
    if (reply.isSignedOff) say(`“${name}” is forgotten`);
    else showSnack(`“${name}” did not confirm it, so this Mac can still be in its list. You can remove it there.`);
  };
  return (
    <Confirm
      title={`Forget “${name}”?`}
      safe={cancel}
      onClose={close}
      buttons={
        <>
          <button type="button" className="text" ref={cancel} onClick={close}>
            Cancel
          </button>
          <button type="button" className="filled" onClick={() => void forget()}>
            Forget
          </button>
        </>
      }
    >
      <p>Its window closes, and this Mac loses what it kept of it, such as messages that you did not send. To use it again you need a new link from there.</p>
    </Confirm>
  );
}
