import { useEffect, useRef, useState, type ComponentType } from 'react';
import { screen } from '../theme/screen.ts';

// Large parts, such as the editor and the terminal. The window has them from the start, from its own disk. A page on
// another device gets them when it first needs them, so that it opens quickly over a phone.

const parts: (() => Promise<unknown>)[] = [];

/** Before the window draws anything, so that nothing there ever waits for a part. */
export const loadParts = () => Promise.all(parts.map((load) => load()));

export function later<P extends object>(load: () => Promise<ComponentType<P>>): ComponentType<P> {
  let loaded: ComponentType<P> | null = null;
  const get = async () => (loaded = await load());
  parts.push(get);
  return function Later(props: P) {
    const [state, setState] = useState(() => ({ Part: loaded, hasFailed: false, wasWaiting: loaded === null }));
    const { Part, hasFailed, wasWaiting } = state;
    const box = useRef<HTMLDivElement>(null);
    useEffect(() => {
      if (Part) return;
      get().then(
        (Part) => setState({ Part, hasFailed: false, wasWaiting: true }),
        () => setState({ Part: null, hasFailed: true, wasWaiting: true }),
      );
    }, [Part]);
    // Who came here by a key can type as soon as it is there. The focus waited on the tab meanwhile.
    useEffect(() => {
      if (!Part || !wasWaiting || screen.get().isTouch) return;
      const active = document.activeElement;
      const panel = box.current?.closest('[role=tabpanel]')?.id;
      if (active === document.body || active?.contains(box.current) || (panel && active?.getAttribute('aria-controls') === panel)) box.current?.querySelector<HTMLElement>('[data-first]')?.focus({ preventScroll: true });
    }, [Part, wasWaiting]);
    if (hasFailed) {
      return (
        <div className="empty" role="alert">
          <p>This did not arrive.</p>
          {/* A browser keeps that a part did not come, so only a new load of the page asks for it again. */}
          <button type="button" className="tonal" onClick={() => location.reload()}>
            Load the page again
          </button>
        </div>
      );
    }
    if (!Part) {
      return (
        <p className="dim pad" role="status">
          Loading…
        </p>
      );
    }
    return wasWaiting ? (
      <div ref={box} style={{ display: 'contents' }}>
        <Part {...props} />
      </div>
    ) : (
      <Part {...props} />
    );
  };
}
