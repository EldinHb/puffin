import { useLayoutEffect, useRef } from 'react';

const NEAR_END = 8;

/**
 * Keeps a list at its end while it grows, but never pulls the user down who scrolled up.
 * Returns refs for the scrolling element and its content.
 */
export function useStickyScroll() {
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const isAtEnd = useRef(true);

  const toEnd = () => {
    isAtEnd.current = true;
    if (scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
  };

  /** For adding something above: call it before, and what it returns after. What is on screen stays there. */
  const holdPlace = () => {
    const view = scroller.current!;
    const fromEnd = view.scrollHeight - view.scrollTop;
    return () => {
      view.scrollTop = view.scrollHeight - fromEnd;
    };
  };

  useLayoutEffect(() => {
    const view = scroller.current;
    if (!view || !content.current) return;
    let last = view.scrollTop;

    const onScroll = () => {
      const left = view.scrollHeight - view.scrollTop - view.clientHeight;
      // Any move up means: let me read. Reaching the end again means: go along.
      if (left <= 1) isAtEnd.current = true;
      else if (view.scrollTop < last) isAtEnd.current = false;
      else if (left < NEAR_END) isAtEnd.current = true;
      last = view.scrollTop;
    };
    // This comes before the scroll itself, and text can arrive in between.
    const onWheel = (event: WheelEvent) => {
      if (event.deltaY < 0 && view.scrollHeight > view.clientHeight) isAtEnd.current = false;
    };
    const follow = () => {
      if (isAtEnd.current) view.scrollTop = view.scrollHeight;
      last = view.scrollTop;
    };

    view.addEventListener('scroll', onScroll, { passive: true });
    view.addEventListener('wheel', onWheel, { passive: true });
    const sizes = new ResizeObserver(follow);
    sizes.observe(view);
    sizes.observe(content.current);
    follow();
    return () => {
      view.removeEventListener('scroll', onScroll);
      view.removeEventListener('wheel', onWheel);
      sizes.disconnect();
    };
  }, []);

  return { scroller, content, toEnd, holdPlace };
}
