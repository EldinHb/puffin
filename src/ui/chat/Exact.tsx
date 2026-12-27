import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ApprovalItem } from '../../protocol/index.ts';
import { exactPieces, gistOf, RUN } from './exact.ts';

/** Text in which nothing can hide. */
export function Exact({ text }: { text: string }) {
  const pieces = useMemo(() => exactPieces(text), [text]);
  return (
    <bdo dir="ltr">
      {pieces.map((piece, index) =>
        piece.isHidden ? (
          <mark key={index} title="A character you would not see">
            {piece.text}
          </mark>
        ) : (
          piece.text
        ),
      )}
    </bdo>
  );
}

/** What an approval is for, in one line: the command itself, or its title with what comes first. */
export function Gist({ item: { title, detail } }: { item: Pick<ApprovalItem, 'title' | 'detail'> }) {
  const { folder, first, more } = gistOf(detail);
  return (
    <>
      {title !== RUN && (
        <>
          <Exact text={title} />
          {' · '}
        </>
      )}
      <code>
        {folder && '… '}
        <Exact text={first} />
        {more && ' …'}
      </code>
    </>
  );
}

/** Something that has to be complete. When it is long it scrolls, and says so until its end is in view. */
export function ReadAll({ label, children }: { label: string; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [hasMore, setHasMore] = useState(false);

  useLayoutEffect(() => {
    const view = box.current!;
    const look = () => setHasMore(view.scrollHeight - view.scrollTop - view.clientHeight > 2);
    look();
    view.addEventListener('scroll', look, { passive: true });
    const sizes = new ResizeObserver(look);
    sizes.observe(view);
    sizes.observe(view.firstElementChild!);
    return () => {
      view.removeEventListener('scroll', look);
      sizes.disconnect();
    };
  }, []);

  return (
    <div className="read-all">
      <div ref={box} tabIndex={0} role="group" aria-label={label}>
        {children}
      </div>
      {hasMore && <p className="more">There is more below. Scroll to read all of it.</p>}
    </div>
  );
}
