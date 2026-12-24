import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { isSlow, useEngine } from '../client.ts';
import { Palette } from '../commands/Palette.tsx';
import { PANE_KEYS } from '../commands/keys.ts';
import { Boundary } from '../components/Boundary.tsx';
import { Icon } from '../components/Icon.tsx';
import { isDragging } from '../panes/drag.ts';
import { focusTab } from '../lib/focus.ts';
import { enter } from '../lib/motion.ts';
import { useStore } from '../lib/store.ts';
import { cx } from '../lib/text.ts';
import { closeMenu, holdSnack, menu, paletteOpen, paneKeys, snack, spoken, undo } from './state.ts';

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
  const text = useStore(spoken);
  return (
    <>
      <Snack />
      {hasPaneKeys && <KeyStrip />}
      {openMenu && <Menu key={openMenu.label} />}
      {isPaletteOpen && <Palette />}
      <Tip />
      <div className="sr" aria-live="polite">
        {text}
      </div>
    </>
  );
}

function Menu() {
  const element = useRef<HTMLDivElement>(null);
  const [{ anchor, label, items }] = useState(() => menu.get()!);

  useLayoutEffect(() => {
    const own = element.current!;
    const from = anchor.getBoundingClientRect();
    const fitsBelow = from.bottom + 6 + own.offsetHeight < innerHeight - 8;
    own.style.left = `${Math.max(8, Math.min(from.left, innerWidth - own.offsetWidth - 8))}px`;
    own.style.top = `${Math.max(8, fitsBelow ? from.bottom + 6 : from.top - own.offsetHeight - 6)}px`;
    own.style.transformOrigin = fitsBelow ? 'top left' : 'bottom left';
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
  }, [anchor]);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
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
    <div ref={element} className="menu" role="menu" aria-label={label} onKeyDown={onKeyDown}>
      {items.map((item, index) => {
        if ('head' in item) {
          return (
            <p key={index} className="menu-head">
              {item.head}
            </p>
          );
        }
        const isChoice = item.checked !== undefined;
        return (
          <button
            key={index}
            type="button"
            tabIndex={-1}
            role={isChoice ? 'menuitemradio' : 'menuitem'}
            aria-checked={item.checked}
            onClick={() => {
              closeMenu({ focusBack: true });
              item.run();
            }}
          >
            {item.icon ? <Icon name={item.icon} /> : item.checked ? <Icon name="check" /> : hasChecks && <span className="ic" />}
            <span>
              {item.text}
              {item.sub && <small>{item.sub}</small>}
            </span>
          </button>
        );
      })}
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
      <span>{last?.text}</span>
      {last?.undo && (
        <button
          type="button"
          onClick={() => {
            focusTab(); // The button goes away.
            undo(last.undo!);
          }}
        >
          Undo
        </button>
      )}
    </div>
  );
}

/** The pane keys, on one line in the title bar. What does not fit is left out; Settings has them all. */
function KeyStrip() {
  const isCovered = useStore(snack, (now) => now !== null);
  const element = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    enter(element.current!, 'strip');
    document.body.classList.add('panekeys');
    return () => document.body.classList.remove('panekeys');
  }, []);
  return (
    <div ref={element} className={cx('keystrip', isCovered && 'covered')}>
      <div>
        {PANE_KEYS.slice(0, -1).map(({ keys, short }) => (
          <span key={keys}>
            <kbd>{keys}</kbd>
            {short}
          </span>
        ))}
      </div>
      <span>
        <kbd>{PANE_KEYS.at(-1)!.keys}</kbd>
        {PANE_KEYS.at(-1)!.short}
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
    const hide = () => {
      clearTimeout(timer);
      setTarget(null);
    };
    const show = (event: Event) => {
      hide();
      const found = (event.target as Element).closest?.<HTMLElement>('[data-tip]');
      const isByKeyboard = event.type === 'focusin';
      if (!found || menu.get() || isDragging() || (isByKeyboard && !found.matches(':focus-visible'))) return;
      timer = setTimeout(() => found.isConnected && setTarget(found), TIP_AFTER);
    };
    const showOn = ['pointerover', 'focusin'];
    const hideOn = ['pointerdown', 'focusout', 'scroll', 'keydown'];
    for (const name of showOn) document.addEventListener(name, show);
    for (const name of hideOn) document.addEventListener(name, hide, { capture: true });
    return () => {
      clearTimeout(timer);
      for (const name of showOn) document.removeEventListener(name, show);
      for (const name of hideOn) document.removeEventListener(name, hide, { capture: true });
    };
  }, []);

  useLayoutEffect(() => {
    const own = element.current;
    if (!own || !target) return;
    const from = target.getBoundingClientRect();
    const isInRail = target.closest('#rail') !== null;
    const isLow = from.bottom + 34 > innerHeight;
    const left = isInRail ? from.right + 8 : from.left + from.width / 2 - own.offsetWidth / 2;
    const top = isInRail ? from.top + from.height / 2 - own.offsetHeight / 2 : isLow ? from.top - own.offsetHeight - 6 : from.bottom + 6;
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

const TELL_AFTER = 800;

const NOT_RESPONDING = 'The engine is not responding. Puffin keeps waiting for it.';

/** Says in the title bar that the connection is lost, or that the engine hangs. Short gaps are not worth a word. */
export function Connection() {
  const isHanging = useStore(isSlow);
  const isCovered = useStore(snack, (now) => now !== null);
  const hasPaneKeys = useStore(paneKeys);
  const isOffline = useEngine((state) => state.connection === 'offline');
  const problem = useEngine((state) => state.problem);
  const [isShown, setShown] = useState(false);

  useEffect(() => {
    if (!isOffline) return;
    const timer = setTimeout(() => setShown(true), TELL_AFTER);
    return () => {
      clearTimeout(timer);
      setShown(false);
    };
  }, [isOffline]);

  const lost = problem ? [problem.message, problem.fix].filter(Boolean).join(' ') : 'The connection to the engine is lost. Puffin restores it by itself.';
  const text = isShown ? lost : NOT_RESPONDING;
  return (
    <div role="status">
      {(isShown || isHanging) && (
        <p className={cx('connection', (isCovered || hasPaneKeys) && 'covered')} data-tip={text}>
          <Icon name="cloud_off" />
          <span>{text}</span>
        </p>
      )}
    </div>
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
  return (
    <div className="empty starting" role="status">
      <h2>{problem?.message ?? 'Starting'}</h2>
      <p>{problem ? problem.fix : 'The engine takes a little longer than usual.'}</p>
    </div>
  );
}
