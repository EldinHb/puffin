import { useLayoutEffect, useRef, useState } from 'react';
import type { Problem } from '../../protocol/index.ts';
import { keepAndRemove, removeNow } from '../chat/actions.ts';
import { Notice } from '../chat/Notice.tsx';
import { nameOf } from '../chat/repositories.ts';
import { enter } from '../lib/motion.ts';
import { listed } from '../lib/text.ts';
import { removal, type OwnBranch, type Removal as Asked } from './state.ts';

/** "feature", and with more repositories "feature in garden-planner" */
export const branchNames = (branches: OwnBranch[], hasMore: boolean) => listed(branches.map(({ repositoryId, name }) => (hasMore ? `${name} in ${nameOf(repositoryId)}` : name)));

/** Asks before a chat goes that is the only one to show some of its work. Any other chat goes at once. */
export function Removal({ chatId, title, branches, hasMore, leave }: Asked) {
  const dialog = useRef<HTMLDialogElement>(null);
  const keepIt = useRef<HTMLButtonElement>(null);
  const [isBusy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const isOne = branches.length === 1;

  useLayoutEffect(() => {
    const own = dialog.current!;
    own.showModal();
    keepIt.current!.focus(); // Never the one that loses something.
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
        The agent has work on <b>{branchNames(branches, hasMore)}</b> that is in no branch of yours. Puffin keeps it in your repository, but without the chat nothing shows it.
      </p>
      {problem && <Notice problem={problem} />}
      <div className="row end">
        <button type="button" className="text" onClick={close}>
          Cancel
        </button>
        <button type="button" className="tonal" onClick={remove}>
          Remove
        </button>
        <button type="button" className="filled" ref={keepIt} aria-disabled={isBusy || undefined} onClick={() => void keep()}>
          Make {isOne ? 'a branch' : 'branches'} and remove
        </button>
      </div>
    </dialog>
  );
}
