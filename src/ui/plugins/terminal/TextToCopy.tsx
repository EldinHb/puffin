import { useLayoutEffect, useRef } from 'react';
import { showOver } from '../../lib/focus.ts';

/** What the terminal says, as text that the device can select. */
export function TextToCopy({ text, onClose }: { text: string; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const lines = useRef<HTMLPreElement>(null);
  const hide = useRef<() => void>(undefined);
  useLayoutEffect(() => {
    hide.current = showOver(dialog.current!);
    lines.current!.scrollTop = lines.current!.scrollHeight;
  }, []);
  const close = () => {
    hide.current?.();
    onClose();
  };
  return (
    <dialog ref={dialog} className="palette confirm copytext" aria-labelledby="copytext-title" onCancel={close}>
      <h2 id="copytext-title">The text to copy</h2>
      <pre ref={lines} tabIndex={0}>
        {text || 'It says nothing yet.'}
      </pre>
      <div className="row end">
        <button type="button" className="tonal" onClick={close}>
          Close
        </button>
      </div>
    </dialog>
  );
}
