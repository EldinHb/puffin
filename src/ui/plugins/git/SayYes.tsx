import { useLayoutEffect, useRef, type KeyboardEvent } from 'react';

/** One yes, in what others will notice of it. */
export function SayYes({ title, text, onYes, onNo }: { title: string; text: string; onYes: () => void; onNo: () => void }) {
  const box = useRef<HTMLElement>(null);
  useLayoutEffect(() => box.current?.focus(), []);
  const onKey = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    event.stopPropagation();
    onNo();
  };
  return (
    <section ref={box} className="fullask" tabIndex={-1} aria-label={title} onKeyDown={onKey}>
      <b>{title}</b>
      <p>{text}</p>
      <div className="row">
        <button type="button" className="tonal" onClick={onYes}>
          Let them
        </button>
        <button type="button" className="text" onClick={onNo}>
          Cancel
        </button>
      </div>
    </section>
  );
}
