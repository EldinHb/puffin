import { useEffect, useId, useRef } from 'react';

/** The one yes that Full access asks for. The careful answer has the focus, so that a second Enter changes nothing. */
export function AskFull({ text, onYes, onNo }: { text: string; onYes: () => void; onNo: () => void }) {
  const why = useId();
  const no = useRef<HTMLButtonElement>(null);
  useEffect(() => no.current?.focus(), []);
  return (
    <div
      className="fullask"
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
