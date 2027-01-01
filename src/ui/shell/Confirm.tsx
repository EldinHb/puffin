import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject, type SyntheticEvent } from 'react';
import { showOver } from '../lib/focus.ts';
import { enter } from '../lib/motion.ts';
import { cx } from '../lib/text.ts';

/** Asks before something that cannot be taken back. `safe` has the focus at first: never the one that loses something. */
export function Confirm({ title, children, safe, buttons, onClose, className }: { className?: string; title: string; children: ReactNode; safe: RefObject<HTMLElement | null>; buttons: ReactNode; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const text = useRef<HTMLDivElement>(null);
  const [scrolls, setScrolls] = useState(false);

  useLayoutEffect(() => {
    const own = dialog.current!;
    const hide = showOver(own);
    safe.current!.focus();
    enter(own, 'quick');
    return hide;
  }, [safe]);

  // In a small window the text scrolls, also by keyboard, and the buttons stay in view.
  useLayoutEffect(() => {
    const view = text.current!;
    const sizes = new ResizeObserver(() => setScrolls(view.scrollHeight > view.clientHeight + 1));
    sizes.observe(view);
    return () => sizes.disconnect();
  }, []);

  // Gone at once with Escape: `close` comes a moment later, and would take a question with it that was asked in between.
  const cancel = (event: SyntheticEvent) => {
    event.preventDefault();
    onClose();
  };

  return (
    <dialog
      ref={dialog}
      className={cx('palette confirm', className)}
      aria-labelledby="confirm-title"
      aria-describedby="confirm-text"
      onCancel={cancel}
      onClose={() => dialog.current?.open || onClose()}
      onClick={(event) => event.target === dialog.current && onClose()}
    >
      <h2 id="confirm-title">{title}</h2>
      <div id="confirm-text" ref={text} tabIndex={scrolls ? 0 : undefined}>{children}</div>
      <div className="row end">{buttons}</div>
    </dialog>
  );
}
