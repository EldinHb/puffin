import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { arrived, left } from '../lib/arrivals.ts';
import { useEntrance } from '../lib/motion.ts';

/** A part of a chat that enters once, when it is new. ChatTab marks what was already there as seen. */
export function Entering({
  as: Tag,
  kind,
  className,
  id,
  label,
  children,
}: {
  as: 'div' | 'section';
  kind: 'rise' | 'grow';
  className: string;
  /** The item it draws. */
  id: string;
  label?: string;
  children: ReactNode;
}) {
  const element = useRef<HTMLDivElement>(null);
  useEntrance(element, kind, id);
  const isCard = Tag === 'section';
  useLayoutEffect(() => {
    if (!isCard) return;
    arrived(element.current!);
    return left;
  }, [isCard]);
  return (
    <Tag ref={element} className={className} data-item={id} aria-label={label}>
      {children}
    </Tag>
  );
}
