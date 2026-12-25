import { useEffect, useRef, useState } from 'react';
import type { TabProps } from '../../../plugin-api/index.ts';
import { toProblem, type Problem } from '../../../protocol/index.ts';
import { Notice } from '../../chat/Notice.tsx';
import { useStore } from '../../lib/store.ts';
import { activeTab, retarget, workspace } from '../../panes/workspace.ts';
import { appearance } from '../../theme/theme.ts';
import { PlaceMark } from '../PlaceHead.tsx';
import { keepFor } from '../kept.ts';
import { isPlaceThere, placeKey } from '../where.ts';
import { Screen } from './screen.ts';
import { all, link, placeKept, TERMINAL } from './terminals.ts';

const ALL = {};

export function TerminalTab({ about, isInView }: TabProps) {
  const parent = useRef<HTMLDivElement>(null);
  const screen = useRef<Screen | null>(null);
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
    const own = new Screen(parent.current!, {
      onType: (text) => call(link.call('write', { terminalId: about, text })),
      onSize: (size) => isMine && call(link.call('resize', { terminalId: about, ...size })),
      onLink: (address) => void window.puffin.openLink(address),
    });
    screen.current = own;
    const drawn = (characters: number) => call(link.call('drawn', { terminalId: about, characters }));
    const fit = () => {
      isMine = true;
      own.fit();
    };
    const stop = link.watch('screen', { terminalId: about }, {
      value: (value) => {
        if (value.type === 'ended') {
          setEnded(value.code);
          own.end();
        } else if (value.type === 'more') own.write(value.text, () => drawn(value.text.length));
        else {
          setProblem(null);
          isMine = false;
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
    const looks = appearance.subscribe(() => own.look());
    const systems = [matchMedia('(prefers-color-scheme: dark)'), matchMedia('(prefers-contrast: more)')];
    const look = () => own.look();
    systems.forEach((one) => one.addEventListener('change', look));
    void document.fonts.ready.then(fit);
    return () => {
      stop();
      sizes.disconnect();
      looks();
      systems.forEach((one) => one.removeEventListener('change', look));
      own.dispose();
      screen.current = null;
    };
  }, [about]);

  useEffect(() => screen.current?.look(isFocused), [isFocused, about]);
  useEffect(() => screen.current?.setInView(isInView), [isInView, about]);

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

  const isOver = ended !== null || isGone;
  return (
    <div className="terminal">
      <header className="filebar">{place && <PlaceMark place={place} />}</header>
      <div ref={parent} className="screen" data-own-keys="all" hidden={isGone} />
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
