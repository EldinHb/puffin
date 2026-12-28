import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ballOf, inWords, type AnyPull, type Merge, type PullPlace, type Way } from '../../../plugins/git/contract.ts';
import { PRODUCT, type Problem } from '../../../protocol/index.ts';
import { useAnswering } from '../../chat/answering.ts';
import { Entering } from '../../chat/Entering.tsx';
import { Exact } from '../../chat/Exact.tsx';
import { Notice } from '../../chat/Notice.tsx';
import { FixedIcon, Icon } from '../../components/Icon.tsx';
import { Theirs } from '../../components/Theirs.tsx';
import { drawNow, holdFocus } from '../../lib/focus.ts';
import { listed } from '../../lib/text.ts';
import { say } from '../../shell/state.ts';
import { Slow } from '../Refused.tsx';
import { allPulls, leaveMerge, mergeKey, mergePull } from './all-pulls.ts';
import { useCall } from './proposals.ts';
import { Reason } from './PullPart.tsx';

// Merging one of the user's own. The question has the fixed look of approvals, and its yes names what stands in it.

const WAYS: Record<Way, string> = { squash: 'as one commit', merge: 'with a merge commit', rebase: 'commit by commit' };

/** Another commit, branch or way is another question, so nobody says yes to it by habit. */
const keyOf = (url: string, { commit, base, way, stops }: Merge) => JSON.stringify([url, commit, base, way, stops]);

interface CardProps {
  pull: AnyPull;
  merge: Merge;
  login: string | null;
  /** Of an earlier try, where nothing beside the card says it. */
  problem?: Problem | null;
  /** Why it is not asked yet, although it can be merged. */
  waits?: string | null;
}

/** The question itself where nothing is in the way, and else what is. The user can go over what only Puffin would wait for, after a second question that names it. */
function MergeCard({ pull, merge, login, problem = null, waits = null }: CardProps) {
  const { source, status } = pull;
  const { url, number } = source;
  const { isInbox, give } = useAnswering();
  const { isBusy, problem: own } = useCall(mergeKey(url));
  const [isAsked, setAsked] = useState(false);
  const [isDone, setDone] = useState(false);
  const part = useRef<HTMLDivElement>(null);
  const { stops } = merge;
  const wrong = own ?? problem;
  const answer = async (button: HTMLElement, call: () => Promise<boolean>, said: string) => {
    if (isInbox) return give('', call, said); // What went wrong stands in the card.
    const keep = holdFocus(button);
    if (!(await call())) return;
    keep();
    setDone(true);
    say(said);
  };
  const cancel = () => {
    setAsked(false);
    drawNow();
    part.current?.querySelector<HTMLElement>('[data-asks]')?.focus();
  };
  const leave = status.is === 'to-merge' && (
    <button type="button" className={stops.length || waits ? 'text' : undefined} aria-disabled={isBusy || undefined} onClick={({ currentTarget }) => void answer(currentTarget, () => leaveMerge(url, merge.commit), 'Left')}>
      Not this one
    </button>
  );
  if (isDone) return null;
  const canGoOver = stops.every(({ isForUser }) => isForUser);
  return (
    <div ref={part} className="mergepart">
      {isAsked || !(stops.length || waits) ? (
        <MergeQuestion pull={pull} merge={merge} login={login} isBusy={isBusy} leave={!isAsked && leave} onCancel={isAsked ? cancel : null} onYes={(button) => void answer(button, () => mergePull(url, merge), 'Merged')} />
      ) : stops.length ? (
        <Entering as="section" kind="grow" className="card ask" id={keyOf(url, merge)} label={canGoOver ? `Before you merge pull request ${number}` : `Pull request ${number} cannot be merged yet`}>
          <h3>
            <Icon name="front_hand" />
            {canGoOver ? `Before you merge pull request ${number}` : `Pull request ${number} cannot be merged yet`}
          </h3>
          {canGoOver && <p>GitHub allows it. But:</p>}
          <Stops stops={stops} />
          {!canGoOver && <p>{PRODUCT} does not go around the rules of a repository. It looks again by itself.</p>}
          {(canGoOver || leave) && (
            <div className="row">
              {canGoOver && (
                <button type="button" className="tonal" data-asks aria-disabled={isBusy || undefined} onClick={() => setAsked(true)}>
                  Merge anyway
                </button>
              )}
              {leave}
            </div>
          )}
        </Entering>
      ) : (
        <div className="setting">
          <span>{waits}</span>
          <button type="button" className="filled" data-asks onClick={() => setAsked(true)}>
            {status.is === 'left-ready' ? 'Merge it after all' : 'Merge it now'}
          </button>
        </div>
      )}
      {wrong && <Notice problem={wrong} />}
    </div>
  );
}

const Stops = ({ stops }: Pick<Merge, 'stops'>) => (
  <ul>
    {stops.map((stop) => (
      <li key={`${stop.rule} ${stop.why}`}>
        <Reason stop={stop} />
      </li>
    ))}
  </ul>
);

interface QuestionProps extends Pick<CardProps, 'pull' | 'merge' | 'login'> {
  isBusy: boolean;
  leave: ReactNode;
  /** For who asked for it with a click. */
  onCancel: (() => void) | null;
  onYes: (button: HTMLElement) => void;
}

function MergeQuestion({ pull: { source }, merge, login, isBusy, leave, onCancel, onYes }: QuestionProps) {
  const { commit, base, way, approvedBy, stops } = merge;
  const { number, url } = source;
  const cancel = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => cancel.current?.focus(), []); // The button that asked for it is gone.
  return (
    <Entering as="section" kind="grow" className="approval merging" id={`${keyOf(url, merge)} asked`} label="Approval">
      <p className="by">
        <FixedIcon name="shield" /> {PRODUCT} asks for your approval
      </p>
      <h3>
        {stops.length ? (
          <>
            {stops.length === 1 ? stops[0]!.why : `${stops.length} things are in the way.`} Merge into <Exact text={base} /> anyway?
          </>
        ) : (
          <>
            Merge pull request {number} into <Exact text={base} />?
          </>
        )}
      </h3>
      <p>
        <Theirs text={source.title} />, commit <code>{commit.slice(0, 7)}</code>
      </p>
      {stops.length ? (
        (stops.length > 1 || stops[0]!.about) && <Stops stops={stops} />
      ) : (
        <ul className="held">
          <Holds>
            <bdi>{listed(approvedBy)}</bdi>, who can write there, approved exactly this commit
          </Holds>
          <Holds>All checks passed on this commit</Holds>
          <Holds>No comment is open</Holds>
        </ul>
      )}
      <p className="why">
        It goes out as {login ?? 'you'}, {WAYS[way]}, the way this repository does it. The branch stays. It cannot be taken back from here.
      </p>
      <div className="answers">
        {onCancel && (
          <button ref={cancel} type="button" onClick={onCancel}>
            Cancel
          </button>
        )}
        {leave}
        <button type="button" className="yes" aria-disabled={isBusy || undefined} onClick={({ currentTarget }) => onYes(currentTarget)}>
          {isBusy ? (
            'Merging…'
          ) : (
            <>
              Merge {number} into <Exact text={base} /> {stops.length ? 'anyway' : WAYS[way]}
            </>
          )}
        </button>
      </div>
    </Entering>
  );
}

const Holds = ({ children }: { children: ReactNode }) => (
  <li>
    <FixedIcon name="check" />
    <span>{children}</span>
  </li>
);

/** Whether merging is what the user would do next, so that no other button is as strong. */
export const isFreeToMerge = ({ isMine, state, merge }: AnyPull) => isMine && state === 'open' && merge?.stops.length === 0;

/** In the tab of one of the user's own: the merge as soon as GitHub allows it, whatever Puffin does by itself, and else why not. */
export function MergePart({ pull, place: { settings, login }, isPaused }: { pull: AnyPull; place: PullPlace; isPaused: boolean }) {
  const { merge, status, isMine, problem, source, blocked, own } = pull;
  if (!isMine) return null;
  const isLeft = status.is === 'left-ready';
  const isReady = isLeft || status.is === 'to-merge';
  if (!merge) {
    if (isReady && !blocked) return problem ? !settings.isOn && <Notice problem={problem} /> : <Slow text="Asking GitHub whether it can be merged…" />;
    return (
      <div className="setting">
        <span role="status">
          It cannot be merged yet
          <small className="dim">{blocked ?? (ballOf(status) === 'agent' ? 'An agent is not done with it.' : `${inWords(status)}.`)}</small>
        </span>
      </div>
    );
  }
  const goesByItself = settings.isOn && settings.merge === 'by-itself' && own?.does !== 'nothing' && status.is === 'to-merge' && !isPaused && !problem;
  const waits = isLeft ? 'You left this one. It is quiet until something changes in it.' : goesByItself ? `${PRODUCT} merges this by itself, as you chose for this project.` : null;
  return <MergeCard key={`${keyOf(source.url, merge)} ${status.is}`} pull={pull} merge={merge} login={login} waits={waits} />;
}

/** For the Inbox. `otherwise` is for as long as nobody knows what a merge would bring. */
export function MergeOf({ url, otherwise }: { url: string; otherwise: ReactNode }) {
  const { value, state } = allPulls.use({});
  if (!value && state?.is !== 'refused') return null; // In a moment.
  const pull = value?.pulls.find(({ source }) => source.url === url);
  const login = value?.places.find(({ repositoryId }) => repositoryId === pull?.repositoryId)?.login ?? null;
  return pull?.merge ? <MergeCard key={keyOf(url, pull.merge)} pull={pull} merge={pull.merge} login={login} problem={pull.problem} /> : otherwise;
}
