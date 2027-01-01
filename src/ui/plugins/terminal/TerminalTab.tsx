import { useEffect, useRef, useState } from 'react';
import type { TabProps } from '../../../plugin-api/index.ts';
import { toProblem, type Problem } from '../../../protocol/index.ts';
import { Notice } from '../../chat/Notice.tsx';
import { Icon } from '../../components/Icon.tsx';
import { macName } from '../../lib/here.ts';
import { useStore } from '../../lib/store.ts';
import { activeTab, retarget, workspace } from '../../panes/workspace.ts';
import { openLink, openLinkMenu } from '../../shell/links.ts';
import { tabExtras } from '../../shell/phone.ts';
import { openMenu, showSnack, type MenuItem } from '../../shell/state.ts';
import { screen as display } from '../../theme/screen.ts';
import { lookNow } from '../../theme/theme.ts';
import { PlaceMark } from '../PlaceHead.tsx';
import { keepFor } from '../kept.ts';
import { isPlaceThere, placeKey } from '../where.ts';
import { TerminalKeys, type Control } from './Keys.tsx';
import { Screen, textSize } from './screen.ts';
import { all, link, placeKept, TERMINAL } from './terminals.ts';
import { TextToCopy } from './TextToCopy.tsx';

const ALL = {};
const NO_PASTE = 'This browser does not let Puffin paste. Hold your finger on the terminal, and choose Paste.';

export function TerminalTab({ about, isInView }: TabProps) {
  const parent = useRef<HTMLDivElement>(null);
  const screen = useRef<Screen | null>(null);
  const isTouch = useStore(display, (now) => now.isTouch);
  const isPhone = useStore(display, (now) => now.kind === 'phone');
  const [control, setControl] = useState<Control>('off');
  const held = useRef(control);
  const [isForeign, setForeign] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  /** A key, from the keyboard or from the row of keys. */
  const press = useRef<(text: string) => void>(() => {});
  const { value } = all.use(ALL);
  const place = value?.terminals.find(({ id }) => id === about)?.place ?? placeKept(about);
  const [ended, setEnded] = useState<number | null>(null);
  const [isGone, setGone] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const isFocused = useStore(workspace, () => activeTab().kind === TERMINAL && activeTab().about === about);

  useEffect(() => {
    // A call that is refused has a reason that the topic tells too.
    const call = (promise: Promise<unknown>) => void promise.catch(() => {});
    let isMine = false; // The size of the engine is no news for the engine.
    // This screen among all that look, also a second tab of this window: who has the size, and what each has drawn.
    const viewer = crypto.randomUUID();
    // Of all that look at a terminal, one decides its size and answers what a program asks the terminal: who typed last.
    let isHolder = true;
    const holder = () => {
      if (isHolder) return;
      isHolder = true;
      isMine = true;
      own.fit();
      setForeign(false);
      call(link.call('resize', { terminalId: about, ...own.size, by: viewer }));
    };
    const write = (text: string) => {
      let sent = text;
      if (held.current !== 'off' && /^[a-z@[\\\]^_]$/i.test(text)) sent = String.fromCharCode(text.toUpperCase().charCodeAt(0) & 31);
      if (held.current === 'next') setControl((held.current = 'off'));
      call(link.call('write', { terminalId: about, text: sent }));
    };
    const own = new Screen(parent.current!, {
      // What the others answer by themselves would reach the program twice.
      onType: (text) => isHolder && write(text),
      onSize: (size) => isMine && isHolder && call(link.call('resize', { terminalId: about, ...size, by: viewer })),
      onLink: (address, { metaKey }) => (metaKey ? openLink(address, { isOwn: true }) : openLink(address)),
      onLinkMenu: (address, at) => openLinkMenu(parent.current!, address, at),
    });
    screen.current = own;
    press.current = (text) => {
      holder();
      if (text) write(text);
    };
    // Before the terminal hears of it, so that the key itself is not lost.
    const box = parent.current!;
    const takes = ['keydown', 'beforeinput', 'paste', 'click'] as const;
    takes.forEach((type) => box.addEventListener(type, holder, { capture: true }));
    const drawn = (characters: number) => call(link.call('drawn', { terminalId: about, characters, by: viewer }));
    const fit = () => {
      isMine = true;
      if (isHolder) own.fit();
      else setForeign(own.isForeign);
    };
    const stop = link.watch('screen', { terminalId: about, by: viewer }, {
      value: (value) => {
        if (value.type === 'ended') {
          setEnded(value.code);
          own.end();
        } else if (value.type === 'more') own.write(value.text, () => drawn(value.text.length));
        else if (value.type === 'holds') holder();
        else if (value.type === 'size') {
          if (value.by === viewer) return;
          isHolder = false;
          own.take(value);
          setForeign(own.isForeign);
        } else {
          setProblem(null);
          isMine = false;
          isHolder = value.alone;
          own.show(value.text, value, () => {
            drawn(value.text.length);
            fit();
          });
        }
      },
      state: (state) => {
        if (state.is !== 'refused') return;
        if (state.problem.code === 'not-found') setGone(true);
        else setProblem(state.problem);
      },
    });
    const sizes = new ResizeObserver(fit);
    sizes.observe(parent.current!);
    const looks = lookNow.subscribe(() => own.look());
    const sized = textSize.subscribe(() => (own.look(), fit()));
    void document.fonts.ready.then(fit);
    return () => {
      stop();
      sizes.disconnect();
      looks();
      sized();
      takes.forEach((type) => box.removeEventListener(type, holder, { capture: true }));
      own.dispose();
      screen.current = null;
    };
  }, [about]);

  const ofText = (): MenuItem[] => {
    const size = screen.current!.textSize;
    return [
      { text: 'Larger text', cannot: size >= 20 ? 'This is as large as it goes.' : null, run: () => screen.current!.setTextSize(size + 1) },
      { text: 'Smaller text', cannot: size <= 9 ? 'This is as small as it goes.' : null, run: () => screen.current!.setTextSize(size - 1) },
      { text: 'Show the text to copy', run: () => setCopied(screen.current!.text) },
    ];
  };
  const tabId = useStore(workspace, ({ tabs }) => tabs.find((tab) => tab.kind === TERMINAL && tab.about === about)?.id);
  useEffect(() => {
    if (!tabId) return;
    tabExtras.set(tabId, ofText);
    return () => void tabExtras.delete(tabId);
  });

  const paste = async () => {
    try {
      const text = await navigator.clipboard.readText();
      // Through the terminal, which wraps it as the program asked; it only passes on what the holder gives it.
      press.current('');
      screen.current!.paste(text);
    } catch {
      showSnack(NO_PASTE);
    }
  };

  useEffect(() => screen.current?.look(isFocused), [isFocused, about]);
  useEffect(() => screen.current?.setInView(isInView), [isInView, about]);

  const isOver = ended !== null || isGone;
  const again = async () => {
    const tab = activeTab();
    try {
      const { id } = await link.call('open', { place: place!, ...screen.current!.size });
      keepFor(TERMINAL, id, placeKey(place!));
      keepFor(TERMINAL, about, undefined);
      if (ended !== null) void link.call('close', { terminalId: about }).catch(() => {});
      [setEnded, setProblem].forEach((set) => set(null));
      setGone(false);
      retarget(tab.id, id);
      requestAnimationFrame(() => screen.current?.focus());
    } catch (error) {
      setProblem(toProblem(error));
    }
  };

  return (
    <div className="termview">
      <header className="filebar">
        {place && <PlaceMark place={place} />}
        {isTouch && !isPhone && !isGone && (
          <button type="button" className="icon" aria-label="Text of the terminal" aria-haspopup="menu" onClick={(event) => openMenu(event.currentTarget, 'Terminal', ofText())}>
            <Icon name="more_horiz" />
          </button>
        )}
      </header>
      {isForeign && !isGone && (
        <p className="termline" role="status">
          Shown at the size of {macName() ?? 'another device'}. Type here to use yours.
        </p>
      )}
      <div ref={parent} className={isForeign ? 'screen foreign' : 'screen'} data-own-keys="all" hidden={isGone} />
      {isTouch && !isOver && (
        <TerminalKeys control={control} onControl={(next) => setControl((held.current = next))} onKey={(text) => press.current(text)} onArrow={(letter) => press.current(screen.current!.arrow(letter, held.current !== 'off'))} onPaste={() => void paste()} />
      )}
      {copied !== null && <TextToCopy text={copied} onClose={() => setCopied(null)} />}
      {problem && <Notice problem={problem} />}
      {isOver && (
        <div className={isGone ? 'empty' : 'ended'} role="status">
          <p>{isGone ? 'This terminal stopped together with Puffin.' : ended === 0 ? 'The shell ended.' : `The shell ended with code ${ended}.`}</p>
          {place && isPlaceThere(place) && (
            <button type="button" className="tonal" data-first={isGone || undefined} onClick={() => void again()}>
              New terminal here
            </button>
          )}
        </div>
      )}
    </div>
  );
}
