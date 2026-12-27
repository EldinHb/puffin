import type { FormEvent, KeyboardEvent } from 'react';
import type { Thread } from '../../../plugins/git/contract.ts';
import { useStore } from '../../lib/store.ts';
import { say } from '../../shell/state.ts';
import { replies, sendAsNew, sendReply, solve, solveKey, threadKey, writeReply } from './all-pulls.ts';
import { Notice } from '../../chat/Notice.tsx';
import { KeyNotice } from './KeyNotice.tsx';
import { useCall } from './proposals.ts';

/** An answer in the words and the name of the user, and whether the thread is solved. The agent leaves it alone after an answer. */
export function ThreadReply({ url, thread: { id, can, isSolved }, login, onChanged }: { url: string; thread: Thread; login: string | null; onChanged: () => Promise<void> }) {
  const key = threadKey(url, id);
  const text = useStore(replies, (all) => all[key]?.text ?? '');
  const { isBusy: isSending, problem } = useCall(key);
  const { isBusy: isTurning, problem: notTurned } = useCall(solveKey(url, id));
  const isBusy = isSending || isTurning;
  // What is typed never goes away by itself, also when somebody solved the thread meanwhile.
  const isWritten = text !== '';
  const canReply = can?.reply === true && (!isSolved || isWritten);
  const canTurn = isSolved ? can?.reopen : can?.solve;
  const name = login ? `Reply as ${login}` : 'Reply';

  const send = async (isMeant = false, isNew = false) => {
    if (isBusy || !text.trim()) return;
    if (await (isNew ? sendAsNew(url, id) : sendReply(url, id, isMeant))) say('Sent');
    await onChanged(); // Also when it did not go: an earlier try can be there.
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void send();
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key !== 'Enter' || !event.metaKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    void send();
  };
  const turn = async () => {
    if (isBusy || !(await solve(url, id, !isSolved))) return;
    say(isSolved ? 'Opened again' : 'Marked as solved');
    await onChanged();
  };
  if (!canReply && !canTurn && !isWritten) return null;
  return (
    <form className="threadreply" onSubmit={submit}>
      {(canReply || isWritten) && <textarea className="input" rows={1} maxLength={60_000} aria-label={name} placeholder={name} readOnly={isBusy} value={text} onChange={(event) => writeReply(key, event.target.value)} onKeyDown={onKey} />}
      {problem && (
        <div>
          {text && problem.code !== 'has-key' && problem.code !== 'sent-otherwise' && <p>{problem.code === 'github-unavailable' ? 'Puffin does not know yet whether this was sent. It looks again.' : 'This was not sent. Try again.'}</p>}
          <KeyNotice problem={problem} onMeant={() => void send(true)} />
          {text && problem.code === 'sent-otherwise' && (
            <div className="row">
              <button type="button" className="text" aria-disabled={isBusy || undefined} onClick={() => void send(false, true)}>
                Send it as a new reply
              </button>
            </div>
          )}
        </div>
      )}
      {notTurned && <Notice problem={notTurned} />}
      <div className="row end">
        {canTurn && (
          <button type="button" className="text" aria-disabled={isBusy || undefined} onClick={() => void turn()}>
            {isSolved ? 'Open it again' : 'Mark as solved'}
          </button>
        )}
        {canReply && (
          <button className="tonal" disabled={!text.trim()} aria-disabled={isBusy || undefined}>
            Reply
          </button>
        )}
      </div>
    </form>
  );
}
