import { useEffect, useRef, useState } from 'react';
import { PanelView, type Origin } from '../plugins/outside/Panel.tsx';

/** For a new version to draw itself, in milliseconds. */
const DRAWN = 400;

interface LivePanelProps {
  pluginId: string;
  hash: string;
  file: string;
  name: string;
  origin: Origin;
  isInView: boolean;
  isOther: boolean;
}

/** A panel that is being made. A newer version opens behind the one in view, and takes its place once it is there. */
export function LivePanel({ hash, ...rest }: LivePanelProps) {
  const [front, setFront] = useState(hash);
  const [there, setThere] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const had = useRef(false);

  useEffect(() => {
    if (there !== hash || front === hash) return;
    const timer = setTimeout(() => {
      had.current = box.current!.contains(document.activeElement);
      setFront(hash);
    }, DRAWN);
    return () => clearTimeout(timer);
  }, [there, hash, front]);
  // The place that had the focus is gone, and the new one is the same to the user.
  useEffect(() => {
    if (had.current) box.current!.querySelector<HTMLElement>('.webbody')?.focus({ preventScroll: true });
    had.current = false;
  }, [front]);

  return (
    <div ref={box} className="layers">
      {[...new Set([front, hash])].map((one) => (
        <div key={one} className="layer" inert={one !== front}>
          <PanelView hash={one} isWaiting={one !== front} onThere={() => setThere(one)} {...rest} />
        </div>
      ))}
    </div>
  );
}
