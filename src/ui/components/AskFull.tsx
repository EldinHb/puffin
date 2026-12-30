import { useEffect, useId, useLayoutEffect, useRef } from 'react';
import { arrived } from '../lib/arrivals.ts';

/** The one yes that Full access asks for. The careful answer has the focus, so that a second Enter changes nothing. */
export function AskFull({ text, onYes, onNo, isHeld = false }: { text: string; onYes: () => void; onNo: () => void; /** It can come under the pointer, so that a click in the first moment does not count. */ isHeld?: boolean }) {
  const why = useId();
  const no = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => void arrived(box.current!), []);
  useEffect(() => no.current?.focus(), []);
  return (
    <div
      ref={box}
      className="fullask"
      data-answers={isHeld ? '' : undefined}
      role="group"
      aria-label="Full access"
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        onNo();
      }}
    >
      <p id={why}>{text}</p>
      <div className="row">
        <button type="button" className="tonal" aria-describedby={why} onClick={onYes}>
          Use Full access
        </button>
        <button ref={no} type="button" className="text" aria-describedby={why} onClick={onNo}>
          Leave it as it is
        </button>
      </div>
    </div>
  );
}
