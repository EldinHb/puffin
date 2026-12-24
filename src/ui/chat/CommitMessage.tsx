import { useId, useRef, useState } from 'react';
import type { ChangedRepository } from '../../protocol/index.ts';
import { Icon } from '../components/Icon.tsx';
import { drawNow } from '../lib/focus.ts';
import { useStore } from '../lib/store.ts';
import { messageOf, writeMessage, written } from './messages.ts';

/**
 * What the commit of Accept will say: one line, which opens to all of it, to change it. It stays open
 * when the focus leaves, because otherwise Accept would move away under the pointer.
 */
export function CommitMessage({ chatId, repositories, of, isWaiting }: { chatId: string; repositories: ChangedRepository[]; of: string | null; isWaiting: boolean }) {
  const text = useStore(written, (all) => messageOf(all, chatId, repositories[0]!));
  const [isOpen, setOpen] = useState(false);
  const fold = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const id = useId();

  const open = () => {
    setOpen(!isOpen);
    if (isOpen) return;
    drawNow();
    box.current?.focus();
    box.current?.setSelectionRange(0, 0);
  };
  return (
    <div className="message">
      <button ref={fold} type="button" className="fold" aria-expanded={isOpen} aria-controls={isOpen ? id : undefined} aria-label={isOpen ? 'Commit message' : `Commit message: ${text.trim() || 'empty'}`} onClick={open}>
        <Icon name="chevron_right" />
        <b>Commit message</b>
        {!isOpen && <span>{text.trim().split('\n')[0] || 'Empty'}</span>}
      </button>
      {isOpen && (
        <textarea
          ref={box}
          id={id}
          className="input"
          aria-label={of ? `Commit message for ${of}` : 'Commit message'}
          rows={2}
          readOnly={isWaiting}
          value={text}
          onChange={(event) => writeMessage(chatId, repositories, event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return;
            event.stopPropagation();
            setOpen(false);
            fold.current?.focus();
          }}
        />
      )}
    </div>
  );
}
