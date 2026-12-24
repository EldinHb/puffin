import { useLayoutEffect, useRef, useState } from 'react';
import type { Problem } from '../../protocol/index.ts';
import { keepAndRemove, removeNow } from '../chat/actions.ts';
import { Notice } from '../chat/Notice.tsx';
import { nameOf } from '../chat/repositories.ts';
import { enter } from '../lib/motion.ts';
import { listed } from '../lib/text.ts';
import { removal, type OwnBranch, type Removal as Asked } from './state.ts';

/** "try-zones", and with more repositories "try-zones in garden-planner" */
export const branchNames = (branches: OwnBranch[], hasMore: boolean) => listed(branches.map(({ repositoryId, name }) => (hasMore ? `${name} in ${nameOf(repositoryId)}` : name)));

/** Asks before a chat goes that has the only copy of something. Any other chat goes at once. */
export function Removal({ chatId, title, branches, hasMore, leave }: Asked) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const keepIt = useRef<HTMLButtonElement>(null);
  const [isBusy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const isOne = branches?.length === 1;

  useLayoutEffect(() => {
    const own = dialog.current!;
    own.showModal();
    (keepIt.current ?? cancel.current)!.focus(); // Never the one that loses something.
    enter(own, 'quick');
    return () => own.close(); // Gives the focus back.
  }, []);

  const close = () => removal.set(null);
  const remove = () => {
    close();
    void removeNow(chatId, leave);
  };
  const keep = async () => {
    if (isBusy) return;
    setBusy(true);
    setProblem(await keepAndRemove(chatId, leave));
    setBusy(false);
  };

  return (
    <dialog ref={dialog} className="palette confirm" aria-labelledby="removal-title" aria-describedby="removal-text" onClose={() => dialog.current?.open || close()} onClick={(event) => event.target === dialog.current && close()}>
      <h2 id="removal-title">Remove “{title}”?</h2>
      <p id="removal-text">
        {branches ? (
          <>
            The agent made commits on <b>{branchNames(branches, hasMore)}</b> that are only in its copy. A day after you remove the chat they are gone for good.
          </>
        ) : (
          'Puffin could not look in the copy of this chat. If the agent made commits on other branches there, they are gone for good a day after you remove it.'
        )}
      </p>
      {problem && <Notice problem={problem} />}
      <div className="row end">
        <button type="button" className="text" ref={cancel} onClick={close}>
          Cancel
        </button>
        <button type="button" className="tonal" onClick={remove}>
          Remove
        </button>
        {branches && (
          <button type="button" className="filled" ref={keepIt} aria-disabled={isBusy || undefined} onClick={() => void keep()}>
            Keep {isOne ? 'the branch' : 'the branches'} and remove
          </button>
        )}
      </div>
    </dialog>
  );
}
