import { useLayoutEffect, useRef, type ReactNode, type RefObject, type SyntheticEvent } from 'react';
import { showOver } from '../lib/focus.ts';
import { enter } from '../lib/motion.ts';

/** Asks before something that cannot be taken back. `safe` has the focus at first: never the one that loses something. */
export function Confirm({ title, children, safe, buttons, onClose }: { title: string; children: ReactNode; safe: RefObject<HTMLButtonElement | null>; buttons: ReactNode; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);

  useLayoutEffect(() => {
    const own = dialog.current!;
    const hide = showOver(own);
    safe.current!.focus();
    enter(own, 'quick');
    return hide;
  }, [safe]);

  // Gone at once with Escape: `close` comes a moment later, and would take a question with it that was asked in between.
  const cancel = (event: SyntheticEvent) => {
    event.preventDefault();
    onClose();
  };

  return (
    <dialog
      ref={dialog}
      className="palette confirm"
      aria-labelledby="confirm-title"
      aria-describedby="confirm-text"
      onCancel={cancel}
      onClose={() => dialog.current?.open || onClose()}
      onClick={(event) => event.target === dialog.current && onClose()}
    >
      <h2 id="confirm-title">{title}</h2>
      <div id="confirm-text">{children}</div>
      <div className="row end">{buttons}</div>
    </dialog>
  );
}
