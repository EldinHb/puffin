import { useRef, useState } from 'react';
import { visible } from '../../protocol/index.ts';
import { keepAndRemove, removeNow } from '../chat/actions.ts';
import { Notice } from '../chat/Notice.tsx';
import { nameOf } from '../chat/repositories.ts';
import { listed } from '../lib/text.ts';
import { useProblem } from '../lib/problems.ts';
import { Confirm } from './Confirm.tsx';
import { removal, type OwnBranch, type Removal as Asked } from './state.ts';

/** "feature", and with more repositories "feature in garden-planner" */
export const branchNames = (branches: OwnBranch[], hasMore: boolean) => listed(branches.map(({ repositoryId, name }) => (hasMore ? `${visible(name)} in ${nameOf(repositoryId)}` : visible(name))));

/** Asks before a chat goes that is the only one to show some of its work. Any other chat goes at once. */
export function Removal({ chatId, title, branches, hasMore, leave }: Asked) {
  const keepIt = useRef<HTMLButtonElement>(null);
  const [isBusy, setBusy] = useState(false);
  const [problem, setProblem] = useProblem();
  const isOne = branches.length === 1;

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
    <Confirm
      title={`Remove “${title}”?`}
      safe={keepIt}
      onClose={close}
      buttons={
        <>
          <button type="button" className="text" onClick={close}>
            Cancel
          </button>
          <button type="button" className="tonal" onClick={remove}>
            Remove
          </button>
          <button type="button" className="filled" ref={keepIt} aria-disabled={isBusy || undefined} onClick={() => void keep()}>
            Make {isOne ? 'a branch' : 'branches'} and remove
          </button>
        </>
      }
    >
      <p>
        The agent has work on <b>{branchNames(branches, hasMore)}</b> that is in no branch of yours. Puffin keeps it in your repository, but without the chat nothing shows it.
      </p>
      {problem && <Notice problem={problem} />}
    </Confirm>
  );
}
