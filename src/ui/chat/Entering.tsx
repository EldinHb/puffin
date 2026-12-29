import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { arrived, left } from '../lib/arrivals.ts';
import { useEntrance } from '../lib/motion.ts';
import { useFocusOnArrival } from './take-focus.ts';

/** A part of a chat that enters once, when it is new. ChatTab marks what was already there as seen. */
export function Entering({
  as: Tag,
  kind,
  className,
  id,
  label,
  takesFocus = false,
  canFocus = false,
  children,
}: {
  as: 'div' | 'section';
  kind: 'rise' | 'grow';
  className: string;
  /** The item it draws. */
  id: string;
  label?: string;
  /** When it comes while the user is here and does nothing else. */
  takesFocus?: boolean;
  /** The focus can be put on it, when what had it goes away. */
  canFocus?: boolean;
  children: ReactNode;
}) {
  const element = useRef<HTMLDivElement>(null);
  const onKeyDown = useFocusOnArrival(element, id, takesFocus);
  useEntrance(element, kind, id);
  const isCard = Tag === 'section';
  useLayoutEffect(() => {
    if (!isCard) return;
    arrived(element.current!);
    return left;
  }, [isCard]);
  return (
    <Tag ref={element} className={className} data-item={id} aria-label={label} {...(canFocus && { tabIndex: -1 })} {...(takesFocus && { tabIndex: -1, onKeyDown })}>
      {children}
    </Tag>
  );
}
