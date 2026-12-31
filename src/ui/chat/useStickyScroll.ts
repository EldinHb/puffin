import { useLayoutEffect, useRef, useState } from 'react';

const NEAR_END = 8;

/**
 * Keeps a list at its end while it grows, but never pulls the user down who scrolled up.
 * Returns refs for the scrolling element and its content, and whether something new came in below
 * what the user is reading. `isBusy`: what grows now is new, and not an old part that opens.
 */
export function useStickyScroll(isBusy: boolean) {
  const [hasNew, setNew] = useState(false);
  const isGrowing = useRef(isBusy);
  useLayoutEffect(() => {
    isGrowing.current = isBusy;
  }, [isBusy]);
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const isAtEnd = useRef(true);

  const toEnd = () => {
    isAtEnd.current = true;
    setNew(false);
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
    let height = view.scrollHeight;
    // When something goes away the view can get too short for where it was, also for a moment within one
    // change, and the browser moves it up. That is not the user, also when more has come below since: back to the end.
    // Who scrolls up with the wheel is not at the end any more, and stays where they are.
    const losses = new MutationObserver((changes) => {
      if (!isAtEnd.current || !changes.some(({ removedNodes }) => removedNodes.length > 0)) return;
      if (view.scrollTop < last) view.scrollTop = view.scrollHeight;
      last = view.scrollTop;
    });

    const onScroll = () => {
      const left = view.scrollHeight - view.scrollTop - view.clientHeight;
      // Any move up means: let me read. Reaching the end again means: go along.
      if (left <= 1) isAtEnd.current = true;
      else if (view.scrollTop < last) isAtEnd.current = false;
      else if (left < NEAR_END) isAtEnd.current = true;
      last = view.scrollTop;
      if (isAtEnd.current) setNew(false);
    };
    // This comes before the scroll itself, and text can arrive in between.
    const onWheel = (event: WheelEvent) => {
      if (event.deltaY < 0 && view.scrollHeight > view.clientHeight) isAtEnd.current = false;
    };
    const follow = () => {
      if (isAtEnd.current) view.scrollTop = view.scrollHeight;
      else if (isGrowing.current && view.scrollHeight > height) setNew(true);
      height = view.scrollHeight;
      last = view.scrollTop;
    };

    // Something took the user to a place further back. The way to the end is there then, also when nothing is new.
    const onJump = () => {
      if (view.scrollHeight - view.scrollTop - view.clientHeight <= 1) return;
      isAtEnd.current = false;
      last = view.scrollTop;
      setNew(true);
    };

    view.addEventListener('jumped', onJump);
    view.addEventListener('scroll', onScroll, { passive: true });
    view.addEventListener('wheel', onWheel, { passive: true });
    const sizes = new ResizeObserver(follow);
    sizes.observe(view);
    sizes.observe(content.current);
    losses.observe(content.current, { childList: true, subtree: true });
    follow();
    return () => {
      view.removeEventListener('jumped', onJump);
      view.removeEventListener('scroll', onScroll);
      view.removeEventListener('wheel', onWheel);
      sizes.disconnect();
      losses.disconnect();
    };
  }, []);

  return { scroller, content, toEnd, holdPlace, hasNew };
}
