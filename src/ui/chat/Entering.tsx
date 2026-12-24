import { useRef, type ReactNode } from 'react';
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
  return (
    <Tag ref={element} className={className} data-item={id} aria-label={label}>
      {children}
    </Tag>
  );
}
