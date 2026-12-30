import { createContext, useContext, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { ballOf, inWords, type AnyPull, type Merge, type PullPlace, type Way } from '../../../plugins/git/contract.ts';
import { PRODUCT, type ChatState, type Problem, type Source } from '../../../protocol/index.ts';
import { useAnswering } from '../../chat/answering.ts';
import { Entering } from '../../chat/Entering.tsx';
import { Exact } from '../../chat/Exact.tsx';
import { Notice } from '../../chat/Notice.tsx';
import { FixedIcon, Icon } from '../../components/Icon.tsx';
import { Theirs } from '../../components/Theirs.tsx';
import { drawNow, holdFocus } from '../../lib/focus.ts';
import { listed } from '../../lib/text.ts';
import { say } from '../../shell/state.ts';
import { canRead } from './github.ts';
import { AutoMergeRow } from './AutoMerge.tsx';
import { Slow } from '../Refused.tsx';
import { allPulls, leaveMerge, mergeKey, mergePull } from './all-pulls.ts';
import { useCall } from './proposals.ts';
import { Reason } from './PullPart.tsx';

// Merging one of the user's own. The question has the fixed look of approvals, and its yes names what stands in it.

export const WAYS: Record<Way, string> = { squash: 'as one commit', merge: 'with a merge commit', rebase: 'commit by commit' };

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
          {canGoOver && <p>{merge.approvedBy.length > 0 && <><bdi>{listed(merge.approvedBy)}</bdi> approved it. </>}GitHub allows it. But:</p>}
          <Stops stops={stops} />
          {canGoOver && <LeftBehind stops={stops} />}
          {!canGoOver && <p>{PRODUCT} does not go around the rules of a repository. It looks again by itself.</p>}
          {(canGoOver || leave) && (
            <div className="row">
              {canGoOver && (
                <button type="button" className={merge.approvedBy.length ? 'filled' : 'tonal'} data-asks aria-disabled={isBusy || undefined} onClick={() => setAsked(true)}>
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

/** An answer or a change of an agent that waits for a yes does not go along. */
const LeftBehind = ({ stops }: Pick<Merge, 'stops'>) => stops.some(({ rule }) => rule === 'agent') && <p>Merging does not send it. Once it is merged, the card of the agent ends, and nothing of it is sent.</p>;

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
  const onKey = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || !onCancel) return;
    event.preventDefault();
    event.stopPropagation();
    onCancel();
  };
  return (
    <div className="mergepart" onKeyDown={onKey}>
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
        <LeftBehind stops={stops} />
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
    </div>
  );
}

const Holds = ({ children }: { children: ReactNode }) => (
  <li>
    <FixedIcon name="check" />
    <span>{children}</span>
  </li>
);

/** Whether merging is what the user would do next, so that no other button is as strong. */
export const isFreeToMerge = ({ isMine, state, merge }: AnyPull) => isMine && state === 'open' && merge?.stops.every(({ isForUser }) => isForUser) === true;

/** In the tab of one of the user's own: the merge as soon as GitHub allows it, and else why not. Below it what merges by itself. */
export function MergePart({ pull, place: { settings, login }, isPaused }: { pull: AnyPull; place: PullPlace; isPaused: boolean }) {
  if (!pull.isMine) return null;
  return (
    <>
      <MergeNow pull={pull} login={login} isByProject={settings.isOn && settings.merge === 'by-itself' && pull.own?.does !== 'nothing'} isOn={settings.isOn} isPaused={isPaused} />
      <AutoMergeRow pull={pull} login={login} isPaused={isPaused} />
    </>
  );
}

function MergeNow({ pull, login, isByProject, isOn, isPaused }: { pull: AnyPull; login: string | null; isByProject: boolean; isOn: boolean; isPaused: boolean }) {
  const { merge, status, problem, source, blocked, autoMerge } = pull;
  const isLeft = status.is === 'left-ready';
  const isReady = isLeft || status.is === 'to-merge';
  if (!merge) {
    if (isReady && !blocked) return problem ? !isOn && <Notice problem={problem} /> : <Slow text="Asking GitHub whether it can be merged…" />;
    return (
      <div className="setting">
        <span role="status">
          It cannot be merged yet
          <small className="dim">{blocked ?? (ballOf(status) === 'agent' ? 'An agent is not done with it.' : `${inWords(status)}.`)}</small>
        </span>
      </div>
    );
  }
  // Where Puffin does it, a pause holds it. GitHub goes on.
  const goesByItself = status.is === 'to-merge' && !problem && (autoMerge?.isOn ? autoMerge.by === 'github' || !isPaused : isByProject && !isPaused);
  const waits = isLeft ? 'You left this one. It is quiet until something changes in it.' : goesByItself ? (isByProject ? `${PRODUCT} merges this by itself, as you chose for this project.` : `${autoMerge?.by === 'github' ? 'GitHub' : PRODUCT} merges this by itself. You can also do it now.`) : null;
  return <MergeCard key={`${keyOf(source.url, merge)} ${status.is}`} pull={pull} merge={merge} login={login} waits={waits} />;
}

/** One of the user's own as the list of all knows it, with who it goes out as. */
function useOwn(url: string) {
  const { value, state } = allPulls.use({}, canRead());
  const pull = value?.pulls.find((one) => one.source.url === url && one.isMine && one.state === 'open');
  const login = value?.places.find(({ repositoryId }) => repositoryId === pull?.repositoryId)?.login ?? null;
  return { pull, login, isPaused: value?.isPaused ?? false, isKnown: value !== undefined || state?.is === 'refused' };
}

/** In the row of the Inbox of a card of the agent, which is about the answer only. */
export function useMergeTitle(url: string | null, otherwise: string): string {
  const { pull } = useOwn(url ?? '');
  return pull?.merge?.stops.every(({ isForUser }) => isForUser) ? 'Approved, you can merge it' : otherwise;
}

/** For the Inbox. `otherwise` is for as long as nobody knows what a merge would bring. */
export function MergeOf({ url, otherwise }: { url: string; otherwise: ReactNode }) {
  const { pull, login, isPaused, isKnown } = useOwn(url);
  if (!isKnown) return null; // In a moment.
  return (
    <>
      {pull?.merge ? <MergeCard key={keyOf(url, pull.merge)} pull={pull} merge={pull.merge} login={login} problem={pull.problem} /> : otherwise}
      {pull && <AutoMergeRow pull={pull} login={login} isPaused={isPaused} />}
    </>
  );
}

/** Where the merge stands above already, such as in the tab of the pull request. */
export const MergeAbove = createContext(false);

/** Beside a card of the agent: merging is offered first, and answering is up to the user. `isOffered` so that the card steps back. */
export function useMergeBeside(source: Source): { isOffered: boolean; part: ReactNode } {
  const { pull, login, isPaused } = useOwn(source.url);
  const isAbove = useContext(MergeAbove);
  const merge = pull?.merge?.stops.every(({ isForUser }) => isForUser) ? pull.merge : undefined;
  return {
    isOffered: merge !== undefined,
    part: pull && !isAbove && (
      <>
        {merge && <MergeCard key={keyOf(source.url, merge)} pull={pull} merge={merge} login={login} />}
        <AutoMergeRow pull={pull} login={login} isPaused={isPaused} />
      </>
    ),
  };
}

/** Above the reply box of the chat of one of the user's own, in short. Not beside a card that waits there, which has it. */
export function MergeInChat({ chat: { chat, items } }: { chat: ChatState }) {
  const { value } = allPulls.use({}, canRead());
  const beside = new Set(items.flatMap((item) => (item.kind === 'watch' && item.state === 'open' && item.why === 'ready' ? [item.source.url] : [])));
  return value?.pulls
    .filter((pull) => pull.chat?.chatId === chat.id && pull.isMine && pull.state === 'open' && !beside.has(pull.source.url) && (isFreeToMerge(pull) || pull.autoMerge?.isOn))
    .map((pull) => {
      const login = value.places.find(({ repositoryId }) => repositoryId === pull.repositoryId)?.login ?? null;
      const { merge, source } = pull;
      const approved = merge?.approvedBy.length ? `, approved by ${listed(merge.approvedBy)}` : '';
      return (
        <div key={source.url} className="mergeline">
          {merge && isFreeToMerge(pull) && <MergeCard key={keyOf(source.url, merge)} pull={pull} merge={merge} login={login} waits={`Pull request ${source.number} can be merged${approved}.`} />}
          <AutoMergeRow pull={pull} login={login} isPaused={value.isPaused} isShort />
        </div>
      );
    });
}
