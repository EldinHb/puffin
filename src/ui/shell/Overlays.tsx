import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { fileSize, type LowRoom, type Problem } from '../../protocol/index.ts';
import { useEngine } from '../client.ts';
import { FileView } from '../chat/FileView.tsx';
import { viewing } from '../chat/files.ts';
import { Palette } from '../commands/Palette.tsx';
import { paneKeysOf } from '../commands/keys.ts';
import { Boundary } from '../components/Boundary.tsx';
import { Icon } from '../components/Icon.tsx';
import { isDragging } from '../panes/drag.ts';
import { openTab } from '../panes/workspace.ts';
import { arrived } from '../lib/arrivals.ts';
import { focusInside, focusTab } from '../lib/focus.ts';
import { enter } from '../lib/motion.ts';
import { useStore } from '../lib/store.ts';
import { cx, plural } from '../lib/text.ts';
import { AwayLine, RemoteOff, WhichMac } from './Afar.tsx';
import { cancelOpening } from '../remote/local.ts';
import { OpeningPage } from '../remote/OpeningPage.tsx';
import { OtherDialogs } from '../remote/OtherDialogs.tsx';
import { asked as otherAsked } from '../remote/others.ts';
import { PhoneBar } from './Phone.tsx';
import { useTabTitle } from './Afar.tsx';
import { useIsPhone } from '../theme/screen.ts';
import { Folders } from './Folders.tsx';
import { folderAsk } from './folders.ts';
import { LinkPicker } from '../plugins/git/LinkPicker.tsx';
import { choosing } from '../plugins/git/linking.ts';
import { useCopy } from './copy.ts';
import { ProjectRemoval } from './ProjectRemoval.tsx';
import { Removal } from './Removal.tsx';
import { closeMenu, holdSnack, kept, knowsLowRoom, leavingProject, menu, paletteOpen, paneKeys, removal, say, showSnack, snack, spoken, undo, type Kept } from './state.ts';

/** Everything that floats over the window, in a tree of its own. */
export function Overlays() {
  return (
    <Boundary fallback={(again) => <CloseAll onDone={again} />}>
      <All />
    </Boundary>
  );
}

/** After a fault in something that floats: closes it, so that the window can be used again. */
function CloseAll({ onDone }: { onDone: () => void }) {
  useEffect(() => {
    menu.set(null);
    paletteOpen.set(false);
    paneKeys.set(false);
    removal.set(null);
    leavingProject.set(null);
    choosing.set(null);
    viewing.set(null);
    otherAsked.set(null);
    cancelOpening();
    folderAsk.get()?.done(null);
    snack.set(null);
    const timer = setTimeout(onDone, 500);
    return () => clearTimeout(timer);
  });
  return null;
}

function All() {
  const openMenu = useStore(menu);
  const isPaletteOpen = useStore(paletteOpen);
  const hasPaneKeys = useStore(paneKeys);
  const asked = useStore(removal);
  const leaving = useStore(leavingProject);
  const linking = useStore(choosing);
  const text = useStore(spoken);
  const file = useStore(viewing);
  const folder = useStore(folderAsk);
  return (
    <>
      <Snack />
      {hasPaneKeys && <KeyStrip />}
      {openMenu && <Menu key={openMenu.label} />}
      {isPaletteOpen && <Palette />}
      {asked && <Removal key={asked.chatId} {...asked} />}
      {leaving && <ProjectRemoval key={leaving.projectId} {...leaving} />}
      {linking && <LinkPicker tabId={linking.tabId} draftKey={linking.key} repositoryIds={linking.repositoryIds} />}
      {file && <FileView key={file.id} file={file} />}
      {folder && <Folders {...folder} />}
      <OtherDialogs />
      {window.puffin.afar && <OpeningPage />}
      <Tip />
      {window.puffin.afar && <RemoteOff />}
      <div className="sr" aria-live="polite">
        {text}
      </div>
    </>
  );
}

/** From here on a bar has the colour of a warning. The words say the same. */
const NEARLY_ALL = 90;

function Menu() {
  const element = useRef<HTMLDivElement>(null);
  const [{ anchor, at, isAnswer, label, items: given }] = useState(() => menu.get()!);
  const isPhone = useIsPhone();
  useEngine(({ agents }) => agents);
  const items = typeof given === 'function' ? given() : given;

  useLayoutEffect(() => {
    const own = element.current!;
    const from = at ? new DOMRect(at.x, at.y) : anchor.getBoundingClientRect();
    const fitsBelow = from.bottom + 6 + own.offsetHeight < innerHeight - 8;
    own.style.left = `${Math.max(8, Math.min(from.left, innerWidth - own.offsetWidth - 8))}px`;
    own.style.top = `${Math.max(8, fitsBelow ? from.bottom + 6 : from.top - own.offsetHeight - 6)}px`;
    own.style.transformOrigin = fitsBelow ? 'top left' : 'bottom left';
    arrived(own);
    enter(own, 'menu');
    anchor.setAttribute('aria-expanded', 'true');
    (own.querySelector<HTMLElement>('[aria-checked=true]') ?? own.querySelector('button'))?.focus();
    const onPress = ({ target }: Event) => {
      if (!own.contains(target as Node)) closeMenu();
    };
    document.addEventListener('pointerdown', onPress, { capture: true });
    return () => {
      document.removeEventListener('pointerdown', onPress, { capture: true });
      anchor.setAttribute('aria-expanded', 'false');
    };
  }, [anchor, at]);

  // One that grew stays in the window.
  useLayoutEffect(() => {
    const own = element.current!;
    const over = own.offsetTop + own.offsetHeight - (innerHeight - 8);
    if (over > 0) own.style.top = `${Math.max(8, own.offsetTop - over)}px`;
  }, [items.length]);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.repeat && event.key === 'Enter') return event.preventDefault(); // Held down since it opened this.
    const buttons = [...event.currentTarget.querySelectorAll('button')];
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: -1 }[event.key];
    if (to !== undefined) {
      event.preventDefault();
      buttons.at(to % buttons.length)?.focus();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      closeMenu({ focusBack: true });
    }
  };

  const hasChecks = items.some((item) => 'checked' in item);
  return (
    <div ref={element} className="menu" data-answers={isAnswer} role="menu" aria-label={label} onKeyDown={onKeyDown}>
      {/* On a phone it comes from below, away from what it is about, so it says so itself. */}
      {isPhone && <h2>{label}</h2>}
      {items.map((item, index) => {
        if ('head' in item) {
          return (
            <p key={index} className="menu-head">
              {item.head}
            </p>
          );
        }
        const isChoice = item.checked !== undefined;
        const button = (
          <button
            key={item.id ?? index}
            type="button"
            tabIndex={-1}
            role={isChoice ? 'menuitemradio' : 'menuitem'}
            aria-checked={item.checked}
            aria-disabled={item.cannot ? true : undefined}
            onClick={() => {
              if (item.cannot) return;
              closeMenu({ focusBack: true });
              item.run();
            }}
          >
            {item.icon ? <Icon name={item.icon} /> : item.checked ? <Icon name="check" /> : hasChecks && <span className="ic" />}
            <span>
              {item.text}
              {(item.cannot ?? item.sub) && <small>{item.cannot ?? item.sub}</small>}
              {item.uses?.map(({ text, percent }) => (
                <small key={text} className={cx('used', percent >= NEARLY_ALL && 'high')}>
                  {text}
                  <i aria-hidden="true">
                    <i style={{ width: `${percent}%` }} />
                  </i>
                </small>
              ))}
            </span>
            {item.icon && item.checked && <Icon name="check" />}
            {item.count !== undefined && <span className="badge">{item.count}</span>}
          </button>
        );
        if (!item.shut) return button;
        return (
          <div key={item.id ?? index} className="menurow" role="none">
            {button}
            <button
              type="button"
              className="shut"
              tabIndex={-1}
              role="menuitem"
              aria-label={`Close ${item.text}`}
              onClick={() => {
                closeMenu({ focusBack: true });
                item.shut!();
              }}
            >
              <Icon name="close" />
            </button>
          </div>
        );
      })}
      {isPhone && (
        <button type="button" className="cancel" tabIndex={-1} role="menuitem" onClick={() => closeMenu({ focusBack: true })}>
          Cancel
        </button>
      )}
    </div>
  );
}

function Snack() {
  const now = useStore(snack);
  // The words stay while it slides away.
  const [last, setLast] = useState(now);
  if (now && now !== last) setLast(now);
  return (
    <div
      className={cx('snack', now && 'on')}
      role="status"
      onPointerEnter={() => holdSnack(true)}
      onPointerLeave={() => holdSnack(false)}
      onFocus={() => holdSnack(true)}
      onBlur={() => holdSnack(false)}
    >
      <span data-tip={last?.text}>{last?.text}</span>
      {last?.undo && (
        <button
          type="button"
          onClick={() => {
            focusTab(); // The button goes away.
            if (!last.undo!.label) return undo(last.undo!);
            snack.set(null);
            last.undo!.run();
          }}
        >
          {last.undo.label ?? 'Undo'}
        </button>
      )}
    </div>
  );
}

/** The pane keys, on one line in the title bar. What does not fit is left out; Settings has them all. */
function KeyStrip() {
  const isCovered = useStore(snack, (now) => now !== null);
  const element = useRef<HTMLDivElement>(null);
  const plugins = useEngine((state) => state.plugins);
  const all = paneKeysOf({ plugins });
  useLayoutEffect(() => {
    enter(element.current!, 'strip');
    document.body.classList.add('panekeys');
    return () => document.body.classList.remove('panekeys');
  }, []);
  return (
    <div ref={element} className={cx('keystrip', isCovered && 'covered')}>
      <div>
        {all.slice(0, -1).map(({ keys, short }) => (
          <span key={keys}>
            <kbd>{keys}</kbd>
            {short}
          </span>
        ))}
      </div>
      <span>
        <kbd>{all.at(-1)!.keys}</kbd>
        {all.at(-1)!.short}
      </span>
    </div>
  );
}

const TIP_AFTER = 350;

/** Shows the `data-tip` of what the pointer or the keyboard is on. */
function Tip() {
  const [target, setTarget] = useState<HTMLElement | null>(null);
  const element = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let found: HTMLElement | null = null;
    /** Who clicked it knows what it is. No tip until the pointer was somewhere else. */
    let pressed: Element | null = null;
    const tipped = ({ target }: Event) => (target as Element).closest<HTMLElement>('[data-tip]');
    const hide = (event: Event) => {
      if (event.type === 'pointerdown') pressed = tipped(event);
      clearTimeout(timer);
      found = null;
      setTarget(null);
    };
    // Looks again when the time has come, because things can move and change meanwhile.
    const showSoon = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (!found?.matches(':hover, :focus-visible') || (found.hasAttribute('data-tip-if-cut') && !isCut(found)) || menu.get() || isDragging()) return;
        setTarget(found);
      }, TIP_AFTER);
    };
    const show = (event: Event) => {
      hide(event);
      const next = tipped(event);
      if (event.type === 'pointerover' && next !== pressed) pressed = null;
      if (!next || next === pressed || (event.type === 'focusin' && !next.matches(':focus-visible'))) return;
      found = next;
      showSoon();
    };
    // Only what moves the target counts, not a chat that streams somewhere else. When it stands still again, the tip comes back.
    const onScroll = (event: Event) => {
      if (!found || !(event.target as Node).contains(found)) return;
      setTarget(null);
      showSoon();
    };
    const showOn = ['pointerover', 'focusin'];
    const hideOn = ['pointerdown', 'focusout', 'keydown'];
    for (const name of showOn) document.addEventListener(name, show);
    for (const name of hideOn) document.addEventListener(name, hide, { capture: true });
    document.addEventListener('scroll', onScroll, { capture: true });
    return () => {
      clearTimeout(timer);
      for (const name of showOn) document.removeEventListener(name, show);
      for (const name of hideOn) document.removeEventListener(name, hide, { capture: true });
      document.removeEventListener('scroll', onScroll, { capture: true });
    };
  }, []);

  useLayoutEffect(() => {
    const own = element.current;
    if (!own || !target) return;
    const from = target.getBoundingClientRect();
    const isInRail = target.closest('#rail') !== null;
    // Below a bar of the browser it would lie over the page, which then has to make way.
    const isLow = from.bottom + own.offsetHeight + 10 > innerHeight || target.closest('.webbar') !== null;
    const besideOf = isInRail ? from : target.closest('.item') && target.closest('#side')?.getBoundingClientRect();
    const left = besideOf ? besideOf.right + 8 : from.left + from.width / 2 - own.offsetWidth / 2;
    const top = besideOf ? from.top + from.height / 2 - own.offsetHeight / 2 : isLow ? from.top - own.offsetHeight - 6 : from.bottom + 6;
    own.style.left = `${Math.max(8, Math.min(left, innerWidth - own.offsetWidth - 8))}px`;
    own.style.top = `${top}px`;
    own.animate([{ opacity: 0 }, {}], { id: 'tip', duration: 150 });
  }, [target]);

  if (!target) return null;
  return (
    <div ref={element} className="tip" aria-hidden="true">
      {target.dataset.tip}
    </div>
  );
}

/** Whether some text in it does not fit. */
const isCut = (element: HTMLElement) => [...element.querySelectorAll('span')].some((one) => one.scrollWidth > one.clientWidth);

const TELL_AFTER = 800;
/** A phone that comes out of a pocket needs a moment, and that is not worth a word. */
const TELL_AFTER_AFAR = 2000;

/** Says in the title bar that the connection is lost, or that the engine hangs. Short gaps are not worth a word. Else, what is kept there. */
function PhoneTop() {
  useTabTitle();
  return <PhoneBar />;
}

export function Connection() {
  const isCovered = useStore(snack, (now) => now !== null);
  const hasPaneKeys = useStore(paneKeys);
  // An engine that hangs keeps its connection, but nothing gets through.
  const isOffline = useEngine((state) => state.connection === 'offline' || state.problem !== null);
  const problem = useEngine((state) => state.problem);
  const damaged = useStore(kept);
  const lowRoom = useEngine((state) => state.lowRoom);
  const isOnline = useEngine((state) => state.connection === 'online');
  const isKnown = useStore(knowsLowRoom);
  const [isShown, setShown] = useState(false);
  const isAfar = Boolean(window.puffin.afar);
  /** Whether a screen reader heard that the connection was gone, so that it also hears that it is back. */
  const wasTold = useRef(false);

  useEffect(() => {
    if (!isOffline) {
      if (wasTold.current) say('Connected again');
      wasTold.current = false;
      return;
    }
    const timer = setTimeout(
      () => {
        wasTold.current = isAfar;
        setShown(true);
      },
      isAfar ? TELL_AFTER_AFAR : TELL_AFTER,
    );
    return () => {
      clearTimeout(timer);
      setShown(false);
    };
  }, [isOffline, isAfar]);

  useEffect(() => {
    if (isOnline && !lowRoom) knowsLowRoom.set(false);
  }, [isOnline, lowRoom]);

  const text = problem ? [problem.message, problem.fix].filter(Boolean).join(' ') : 'The connection to the engine is lost. Puffin restores it by itself.';
  const look = cx('connection', (isCovered || hasPaneKeys) && 'covered');
  const isPhone = useIsPhone();
  return (
    <>
      {isPhone && <PhoneTop />}
      <div role="status">
        {!isShown && damaged && <KeptFile look={look} {...damaged} />}
        {!isShown && !damaged && lowRoom && !isKnown && <LittleRoom look={look} {...lowRoom} />}
        {isShown && isAfar && problem?.code !== 'remote-off' && <AwayLine look={look} problem={problem} />}
        {isShown && !isAfar && (
          <p className={look} data-tip={text}>
            <Icon name="cloud_off" />
            <span>{text}</span>
            <Remedy problem={problem} look="text" />
          </p>
        )}
      </div>
      {isAfar && !isPhone && <WhichMac />}
    </>
  );
}

/** The disk is nearly full, and a part of that is what Puffin keeps. Only the user empties it early. */
function LittleRoom({ look, free, kept }: LowRoom & { look: string }) {
  const text = `Your disk is nearly full: ${fileSize(free)} free. Puffin keeps ${fileSize(kept)} for you.`;
  return (
    <p className={look}>
      <Icon name="database" />
      <span data-tip={text}>{text}</span>
      <button
        type="button"
        className="text"
        onClick={() => {
          knowsLowRoom.set(true);
          focusInside(openTab('settings', 'kept').id);
        }}
      >
        Look at it
      </button>
      <button
        type="button"
        className="icon"
        aria-label="Close this message"
        data-tip="Close"
        onClick={() => {
          focusTab(); // The button goes away.
          knowsLowRoom.set(true);
        }}
      >
        <Icon name="close" />
      </button>
    </p>
  );
}

function KeptFile({ look, text, path }: Kept & { look: string }) {
  const [isCopied, copy] = useCopy(path);
  return (
    <p className={look}>
      <Icon name="database" />
      <span data-tip={`${text} ${path}`}>{text}</span>
      <button type="button" className="text" data-tip={path} onClick={copy}>
        {isCopied ? 'Copied' : 'Copy the path'}
      </button>
      <button
        type="button"
        className="icon"
        aria-label="Close this message"
        data-tip="Close"
        onClick={() => {
          focusTab(); // The button goes away.
          kept.set(null);
        }}
      >
        <Icon name="close" />
      </button>
    </p>
  );
}

/** The button for the problems that only the user can end. */
function Remedy({ problem, look }: { problem: Problem | null; look: 'text' | 'filled' }) {
  const [isBusy, setBusy] = useState(false);
  if (!window.puffin.here.repair) return null;
  const act = (work: () => Promise<unknown>) => () => {
    setBusy(true);
    void work().finally(() => setBusy(false));
  };
  if (problem?.code === 'engine-hangs') {
    return (
      <button
        type="button"
        className={look}
        data-tip="Agents that are working stop. You can continue them."
        disabled={isBusy}
        onClick={act(() => window.puffin.restartEngine())}
      >
        Restart the engine
      </button>
    );
  }
  if (problem?.code !== 'data-damaged') return null;
  const startFresh = async () => {
    const reply = await window.puffin.startFresh();
    if (!reply.ok) return showSnack([reply.problem.message, reply.problem.fix].filter(Boolean).join(' '));
    const { chats, isComplete, keptAs } = reply.value;
    kept.set({
      text: `${plural(chats, 'chat')} saved${isComplete ? '' : ', and some things could not be read'}. The damaged file is kept as ${keptAs.split('/').at(-1)}.`,
      path: keptAs,
    });
  };
  return (
    <button type="button" className={look} disabled={isBusy} onClick={act(startFresh)}>
      Start fresh
    </button>
  );
}

/** Before the first connection there is nothing to draw. This only speaks up when that takes long. */
export function Starting() {
  const problem = useEngine((state) => state.problem);
  const [isSlow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 1500);
    return () => clearTimeout(timer);
  }, []);
  if (!isSlow && !problem) return null;
  if (window.puffin.afar) {
    return (
      <div className="empty starting" role="status">
        {problem?.code === 'remote-off' ? <RemoteOff /> : <AwayLine look="connection" problem={problem} />}
        <Snack />
      </div>
    );
  }
  return (
    <div className="empty starting" role="status">
      <h2>{problem?.message ?? 'Starting'}</h2>
      <p>{problem ? problem.fix : 'The engine takes a little longer than usual.'}</p>
      <Remedy problem={problem} look="filled" />
      <Snack />
    </div>
  );
}
