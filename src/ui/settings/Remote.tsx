import { LOCAL } from '../components/Waits.tsx';
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { toProblem, type Device, type Problem, type RemoteProblem } from '../../protocol/index.ts';
import { Notice } from '../chat/Notice.tsx';
import { request, useEngine } from '../client.ts';
import { Icon } from '../components/Icon.tsx';
import { Switch } from '../components/Switch.tsx';
import type { IconName } from '../icons/icons.ts';
import { theMac } from '../lib/here.ts';
import { useHeld } from '../lib/held.ts';
import { useProblem } from '../lib/problems.ts';
import { savedStore } from '../lib/saved.ts';
import { useStore } from '../lib/store.ts';
import { dayAndTime, day } from '../lib/text.ts';
import { AddDevice } from '../remote/AddDevice.tsx';
import { OpenPages } from '../remote/OpenPages.tsx';
import { asked, others } from '../remote/others.ts';
import { canAll } from '../remote/words.ts';
import { Confirm } from '../shell/Confirm.tsx';
import { useCopy } from '../shell/copy.ts';
import { say, showSnack } from '../shell/state.ts';

const MOST_DEVICES = 50;
const SWITCH = 'Let other devices use this Puffin';

export function Remote() {
  const heading = useRef<HTMLHeadingElement>(null);
  const remote = useEngine((state) => state.remote);
  const [problem, setProblem] = useProblem();
  const [asksOff, setAsksOff] = useState(false);
  const turn = (isOn: boolean) => {
    setProblem(null);
    request('setRemote', { isOn }).catch(setProblem);
  };
  return (
    <div className="remote">
      <h2 ref={heading} tabIndex={-1}>
        Remote
      </h2>
      <p className="dim">Use this Puffin from your phone, a tablet, a browser or another Mac. It goes through Tailscale, so nothing is open to the internet.</p>
      <div className="setting">
        <div>
          <span>{SWITCH}</span>
          <small className="dim" id="remote-can">
            {canAll()}
          </small>
        </div>
        {/* From afar, turning it off cuts the branch that the user sits on. */}
        <Switch isOn={remote.isOn} label={SWITCH} describedBy="remote-can" onChange={(next) => (!next && window.puffin.afar ? setAsksOff(true) : turn(next))} />
      </div>
      {problem && <Notice problem={problem} />}
      <State />
      {remote.isOn && <Devices />}
      <OpenPages onNoneLeft={() => heading.current?.focus()} />
      {remote.isOn && <Away />}
      {window.puffin.here.mac === null && <Others />}
      {asksOff && (
        <Asks
          title="Turn off Remote from here?"
          yes="Turn off"
          onClose={() => setAsksOff(false)}
          onYes={() => {
            setAsksOff(false);
            turn(false);
          }}
        >
          You lose the connection at once, and so do all other devices. You can only turn it on again on {theMac()} itself.
        </Asks>
      )}
    </div>
  );
}

function Asks({ title, yes, children, onClose, onYes }: { title: string; yes: string; children: React.ReactNode; onClose: () => void; onYes: () => void }) {
  const cancel = useRef<HTMLButtonElement>(null);
  return (
    <Confirm
      title={title}
      safe={cancel}
      onClose={onClose}
      buttons={
        <>
          <button {...LOCAL} type="button" className="text" ref={cancel} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="filled" onClick={onYes}>
            {yes}
          </button>
        </>
      }
    >
      <p>{children}</p>
    </Confirm>
  );
}

// ---- How it is ----

/** The address that this device saw last, to say when it became another one. */
const seen = savedStore<string>('remote-address', '', (saved) => (typeof saved === 'string' ? saved : null));

/** What the button of a problem says, where its page helps. */
const SOLVE: Partial<Record<RemoteProblem['code'], string>> = {
  'not-installed': 'Get Tailscale',
  'not-running': 'Open Tailscale',
  'signed-out': 'Open Tailscale',
  'not-approved': 'Open the admin console',
  'dns-off': 'Open the admin console',
  'https-off': 'Open the admin console',
  'open-to-all': 'How to turn it off',
  other: 'Open that page',
};

function State() {
  const { state, isOn, address, problem, devices } = useEngine((engine) => engine.remote);
  // What was seen before this page was opened, so that the line stays until the page is left.
  const [before] = useState(() => seen.get());
  const isNew = before !== '' && address !== null && address !== before;
  useEffect(() => {
    if (address) seen.set(address);
  }, [address]);

  if (state === 'starting') {
    return (
      <div className="remotestate" role="status">
        <p>
          <span className="mark on bare" aria-hidden="true" />
          <span>Asking Tailscale for an address</span>
        </p>
        <p className="dim">The first time this can take a minute.</p>
      </div>
    );
  }
  if (state === 'on' && address) return <On address={address} isNew={isNew} />;
  if (!problem) return null;
  return <Trouble key={problem.code} problem={problem} isOn={isOn} hasDevices={devices.length > 0} />;
}

function On({ address, isNew }: { address: string; isNew: boolean }) {
  const [isCopied, copy] = useCopy(address);
  return (
    <div className="remotestate" role="status">
      <p>
        <Icon name="check_circle" filled className="good" />
        <span>On. Your devices reach {theMac()} at</span>
      </p>
      <code>{address}</code>
      {isNew && <p>This address is new. Devices that you added at the one before have to be added again.</p>}
      <div className="row">
        <button type="button" className="tonal" onClick={copy}>
          {isCopied ? 'Copied' : 'Copy the address'}
        </button>
      </div>
      <p className="dim">Only devices in your Tailscale network can open it, and it lets in only those that you add. Tailscale puts the name of this address in a public list of certificates.</p>
    </div>
  );
}

function Trouble({ problem: { code, message, fix, link }, isOn, hasDevices }: { problem: RemoteProblem; isOn: boolean; hasDevices: boolean }) {
  const [isLooking, setLooking] = useState(false);
  const [failed, setFailed] = useProblem();
  const look = async () => {
    if (isLooking) return;
    setLooking(true);
    setFailed(null);
    try {
      await request('setRemote', { isOn });
    } catch (error) {
      setFailed(toProblem(error));
    } finally {
      setLooking(false);
    }
  };
  const solve = link === null ? undefined : SOLVE[code];
  // Without a page to go to, looking again is all there is to do.
  const again = code === 'not-undone' || (code === 'other' && !solve) ? 'Try again' : 'Look again';
  return (
    <div className="remotestate" role="alert">
      <p>
        <Icon name="error" className="bad" />
        <span>{message}</span>
      </p>
      {fix && <p>{fix}</p>}
      {code !== 'not-undone' && (
        <p className="dim">
          {hasDevices && `Your devices cannot reach ${theMac()} until then. `}Puffin goes on by itself as soon as this is solved.
        </p>
      )}
      <div className="row">
        {solve && (
          <button type="button" className="tonal" onClick={() => void window.puffin.openLink(link!)}>
            {solve}
          </button>
        )}
        <button type="button" className={solve ? 'text' : 'tonal'} aria-disabled={isLooking || undefined} onClick={() => void look()}>
          {isLooking && <span className="mark on bare" aria-hidden="true" />}
          {again}
        </button>
      </div>
      {failed && <Notice problem={failed} />}
    </div>
  );
}

// ---- Who can come ----

const KINDS: Record<Device['kind'], { icon: IconName; name: string }> = { browser: { icon: 'language', name: 'Browser' }, app: { icon: 'laptop_mac', name: 'Puffin app' }, other: { icon: 'devices', name: 'Another program' } };

function lastUse({ isConnected, lastSeenAt, pairedAt }: Device) {
  if (isConnected) return 'Connected now';
  if (lastSeenAt === null) return `Added ${since(pairedAt)}, not used yet`;
  return `Last seen ${since(lastSeenAt)}`;
}
/** “today, 14:02”, “yesterday, 16:40”, or “on 14 December”. */
function since(time: number) {
  const said = dayAndTime(time);
  return said === day(time) ? `on ${said}` : said[0]!.toLowerCase() + said.slice(1);
}

function Devices() {
  const devices = useEngine((state) => state.remote.devices);
  const address = useEngine((state) => state.remote.address);
  const own = window.puffin.afar?.deviceId;
  const [isAdding, setAdding] = useState(false);
  const [removed, setRemoved] = useState<Device | null>(null);
  const [problems, setProblems] = useState<Record<string, Problem | undefined>>({});
  const add = useRef<HTMLButtonElement>(null);
  const weight = (one: Device) => (one.id === own ? 2 : one.isConnected ? 1 : 0);
  const sorted = [...devices].sort((a, b) => weight(b) - weight(a) || (b.lastSeenAt ?? b.pairedAt) - (a.lastSeenAt ?? a.pairedAt));
  const { rows, held, hasEnded } = useHeld(sorted, devices, () => add.current?.focus());
  const shown = rows.filter((one) => !hasEnded(one));
  const why = devices.length >= MOST_DEVICES ? `These are ${MOST_DEVICES} devices, the most there can be. Remove one first.` : address === null ? `You can add one as soon as ${theMac()} has its address.` : null;

  const remove = async (device: Device) => {
    setRemoved(null);
    const at = shown.findIndex(({ id }) => id === device.id);
    const next = shown[at + 1]?.id;
    try {
      await request('removeDevice', { deviceId: device.id });
      showSnack(`“${device.name}” is removed`);
      requestAnimationFrame(() => (document.querySelector<HTMLElement>(`[data-remove="${next}"]`) ?? add.current)?.focus());
    } catch (error) {
      setProblems((all) => ({ ...all, [device.id]: toProblem(error) }));
    }
  };

  return (
    <>
      <h3>Devices</h3>
      {devices.length === 0 ? (
        <p>No devices yet. Add one to use this Puffin from there.</p>
      ) : (
        <ul className="devices" aria-label="Devices" {...held} ref={held.ref as React.RefObject<HTMLUListElement>}>
          {shown.map((one) => (
            <DeviceRow key={one.id} device={one} isOwn={one.id === own} problem={problems[one.id]} onRemove={() => setRemoved(one)} />
          ))}
        </ul>
      )}
      <div className="row">
        <button ref={add} type="button" className="tonal" aria-disabled={why !== null || undefined} aria-describedby={why ? 'why-not' : undefined} onClick={() => why === null && setAdding(true)}>
          <Icon name="add" /> Add a device
        </button>
        {why && (
          <span id="why-not" className="dim">
            {why}
          </span>
        )}
      </div>
      {isAdding && (
        <AddDevice
          onClose={() => {
            setAdding(false);
            add.current?.focus();
          }}
          onRemove={(device) => {
            setAdding(false);
            setRemoved(device);
          }}
        />
      )}
      {removed && (
        <Asks title={removed.id === own ? 'Remove the device that you use now?' : `Remove “${removed.name}”?`} yes="Remove" onClose={() => setRemoved(null)} onYes={() => void remove(removed)}>
          {removed.id === own ? `This page then stops at once. To come back you need a new code, from ${theMac()} or from another device.` : 'It loses the connection at once. What it started goes on. To use it again, add it again.'}
        </Asks>
      )}
    </>
  );
}

function DeviceRow({ device, isOwn, problem, onRemove }: { device: Device; isOwn: boolean; problem: Problem | undefined; onRemove: () => void }) {
  const { id, name, kind } = device;
  const [isRenaming, setRenaming] = useState(false);
  const rename = useRef<HTMLButtonElement>(null);
  const wasRenaming = useRef(false);
  // Once the button is there again.
  useLayoutEffect(() => {
    if (!isRenaming && wasRenaming.current) rename.current?.focus();
    wasRenaming.current = isRenaming;
  }, [isRenaming]);
  const stop = () => setRenaming(false);
  const { icon, name: kindName } = KINDS[kind];
  return (
    <li className="device" aria-labelledby={`device-${id}`}>
      <Icon name={icon} />
      {isRenaming ? (
        <div>
          <span id={`device-${id}`} className="sr">
            {name}
          </span>
          <Rename device={device} onDone={stop} />
        </div>
      ) : (
        <>
          <div>
            <b id={`device-${id}`}>{name}</b>
            <small>
              {kindName} · <span className={device.isConnected ? 'now' : undefined}>{isOwn ? 'This device' : lastUse(device)}</span>
            </small>
          </div>
          <div className="row">
            <button ref={rename} type="button" className="text" aria-describedby={`device-${id}`} onClick={() => setRenaming(true)}>
              Rename
            </button>
            <button type="button" className="text" data-remove={id} aria-describedby={`device-${id}`} onClick={onRemove}>
              Remove
            </button>
          </div>
        </>
      )}
      {problem && <Notice problem={problem} />}
    </li>
  );
}

function Rename({ device: { id, name }, onDone }: { device: Device; onDone: () => void }) {
  const [text, setText] = useState(name);
  const [problem, setProblem] = useProblem();
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => field.current!.select(), []);
  const save = async (event: FormEvent) => {
    event.preventDefault();
    const next = text.trim();
    if (!next) return field.current!.focus();
    if (next === name) return onDone();
    try {
      await request('renameDevice', { deviceId: id, name: next });
      say('Renamed');
      onDone();
    } catch (error) {
      setProblem(toProblem(error));
      field.current!.focus();
    }
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    onDone();
  };
  return (
    <>
      <form onSubmit={(event) => void save(event)} onKeyDown={onKeyDown}>
        <input ref={field} className="input" aria-label="Name of this device" maxLength={40} value={text} onChange={(event) => setText(event.target.value)} />
        <button type="submit" className="tonal">
          Save
        </button>
        <button {...LOCAL} type="button" className="text" onClick={onDone}>
          Cancel
        </button>
      </form>
      {problem && <Notice problem={problem} />}
    </>
  );
}

// ---- While the user is away ----

function Away() {
  return (
    <>
      <h3>When you are away</h3>
      <p>Puffin goes on in the background when you quit it, so that your devices can still reach {theMac()}. A Mac that sleeps cannot be reached.</p>
      {!window.puffin.afar && <AtLogin />}
    </>
  );
}

function AtLogin() {
  const [opens, setOpens] = useState<boolean | null>(null);
  const [isRefused, setRefused] = useState(false);
  useEffect(() => {
    let isGone = false;
    void window.puffin.opensAtLogin().then((is) => !isGone && setOpens(is));
    return () => {
      isGone = true;
    };
  }, []);
  if (opens === null) return null;
  const choose = async (next: boolean) => {
    const is = await window.puffin.setOpensAtLogin(next);
    setOpens(is);
    setRefused(is !== next);
  };
  return (
    <>
      <div className="setting">
        <div>
          <span>Open Puffin when I log in</span>
          <small className="dim">After a restart nothing can reach this Mac until Puffin is open.</small>
        </div>
        <Switch isOn={opens} label="Open Puffin when I log in" onChange={(next) => void choose(next)} />
      </div>
      {isRefused && <p role="status">The system did not allow it. Look in System Settings, under Login Items.</p>}
    </>
  );
}

// ---- The Puffins of other Macs ----

function Others() {
  const all = useStore(others);
  return (
    <>
      <h3>Other Puffins</h3>
      <p className="dim">Each opens in a window of its own. What you do there happens on that Mac.</p>
      {all.length > 0 && (
        <ul className="devices" aria-label="Other Puffins">
          {all.map((one) => (
            <li key={one.id} className="device" aria-labelledby={`other-${one.id}`}>
              <Icon name="laptop_mac" />
              <div>
                <b id={`other-${one.id}`}>{one.name}</b>
                <small>{new URL(one.address).host}</small>
              </div>
              <div className="row">
                <button type="button" className="text" aria-describedby={`other-${one.id}`} onClick={() => void window.puffin.openOther(one.id)}>
                  Open
                </button>
                <button type="button" className="text" aria-describedby={`other-${one.id}`} onClick={() => asked.set({ forget: one })}>
                  Forget
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <div className="row">
        <button type="button" className="tonal" onClick={() => asked.set('connect')}>
          Connect to another Puffin
        </button>
      </div>
    </>
  );
}
