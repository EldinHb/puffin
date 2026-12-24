import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { exactPieces } from './exact.ts';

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

/** A command or the like, complete. A long one scrolls, and says so until its end was in view. */
export function ExactBlock({ label, text }: { label: string; text: string }) {
  const box = useRef<HTMLPreElement>(null);
  const [hasMore, setHasMore] = useState(false);

  useLayoutEffect(() => {
    const view = box.current!;
    const look = () => setHasMore(view.scrollHeight - view.scrollTop - view.clientHeight > 2);
    look();
    view.addEventListener('scroll', look, { passive: true });
    const sizes = new ResizeObserver(look);
    sizes.observe(view);
    return () => {
      view.removeEventListener('scroll', look);
      sizes.disconnect();
    };
  }, [text]);

  return (
    <div className="exact">
      <pre ref={box} tabIndex={0} role="group" aria-label={label}>
        <Exact text={text} />
      </pre>
      {hasMore && <p className="more">There is more below. Scroll to read all of it.</p>}
    </div>
  );
}
