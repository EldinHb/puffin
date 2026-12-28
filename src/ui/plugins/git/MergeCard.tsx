import { useState, type ReactNode } from 'react';
import type { AnyPull, Merge, PullPlace, Way } from '../../../plugins/git/contract.ts';
import { PRODUCT, type Problem } from '../../../protocol/index.ts';
import { useAnswering } from '../../chat/answering.ts';
import { Entering } from '../../chat/Entering.tsx';
import { Exact } from '../../chat/Exact.tsx';
import { Notice } from '../../chat/Notice.tsx';
import { FixedIcon, Icon } from '../../components/Icon.tsx';
import { Theirs } from '../../components/Theirs.tsx';
import { focusInside } from '../../lib/focus.ts';
import { listed } from '../../lib/text.ts';
import { openTab } from '../../panes/workspace.ts';
import { linkProps } from '../../shell/links.ts';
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
}

function MergeCard({ pull: { source, status }, merge, login, problem = null }: CardProps) {
  const { isInbox, give } = useAnswering();
  const { isBusy, problem: own } = useCall(mergeKey(source.url));
  const [isDone, setDone] = useState(false);
  const { commit, base, way, approvedBy, stops } = merge;
  const { number, url } = source;
  const wrong = own ?? problem;
  const answer = async (button: HTMLElement, call: () => Promise<boolean>, said: string) => {
    const page = button.closest<HTMLElement>('.scroll');
    const hasFocus = document.activeElement === button;
    let works = false;
    const work = async () => (works = await call()); // What went wrong stands in the card.
    if (isInbox) return give('', work, said);
    if (!(await work())) return;
    if (hasFocus && (document.activeElement === button || document.activeElement === document.body)) page?.focus({ preventScroll: true }); // The card goes away, or is gone.
    setDone(works);
    say(said);
  };
  const leave = status.is !== 'left-ready' && (
    <button type="button" className={stops.length ? 'text' : undefined} aria-disabled={isBusy || undefined} onClick={({ currentTarget }) => void answer(currentTarget, () => leaveMerge(url, commit), 'Left')}>
      Not this one
    </button>
  );
  if (isDone) return null;
  if (stops.length) {
    return (
      <Entering as="section" kind="grow" className="card ask" id={keyOf(url, merge)} label={`Pull request ${number} cannot be merged yet`}>
        <h3>
          <Icon name="front_hand" />
          Pull request {number} cannot be merged yet
        </h3>
        <ul>
          {stops.map((stop) => (
            <li key={`${stop.rule} ${stop.why}`}>
              <Reason stop={stop} />
            </li>
          ))}
        </ul>
        <p>{PRODUCT} does not go around the rules of a repository. It looks again by itself.</p>
        {wrong && <Notice problem={wrong} />}
        {leave && <div className="row">{leave}</div>}
      </Entering>
    );
  }
  return (
    <>
      <Entering as="section" kind="grow" className="approval merging" id={keyOf(url, merge)} label="Approval">
        <p className="by">
          <FixedIcon name="shield" /> {PRODUCT} asks for your approval
        </p>
        <h3>
          Merge pull request {number} into <Exact text={base} />?
        </h3>
        <p>
          <Theirs text={source.title} />, commit <code>{commit.slice(0, 7)}</code>
        </p>
        <ul className="held">
          <Holds>
            <bdi>{listed(approvedBy)}</bdi>, who can write there, approved exactly this commit
          </Holds>
          <Holds>All checks passed on this commit</Holds>
          <Holds>No comment is open</Holds>
        </ul>
        <p className="why">
          It goes out as {login ?? 'you'}, {WAYS[way]}, the way this repository does it. The branch stays. It cannot be taken back from here.
        </p>
        <div className="answers">
          {leave}
          <button type="button" className="yes" aria-disabled={isBusy || undefined} onClick={({ currentTarget }) => void answer(currentTarget, () => mergePull(url, merge), 'Merged')}>
            {isBusy ? (
              'Merging…'
            ) : (
              <>
                Merge {number} into <Exact text={base} /> {WAYS[way]}
              </>
            )}
          </button>
        </div>
      </Entering>
      {wrong && <Notice problem={wrong} />}
    </>
  );
}

const Holds = ({ children }: { children: ReactNode }) => (
  <li>
    <FixedIcon name="check" />
    <span>{children}</span>
  </li>
);

/** In the tab of one of the user's own that is ready. The card stands there at once where it waits for them, and else after a click. */
export function MergePart({ pull, place: { settings, login }, isPaused }: { pull: AnyPull; place: PullPlace; isPaused: boolean }) {
  const { merge, status, isMine, problem, source, blocked } = pull;
  const [isAsked, setAsked] = useState(false);
  const isLeft = status.is === 'left-ready';
  if (!isMine || (!isLeft && status.is !== 'to-merge')) return null;
  if (settings.merge === 'never') {
    return blocked ? null : (
      <div className="setting">
        <span>
          By your settings {PRODUCT} never merges here
          <small className="dim">Merge it on GitHub, or let {PRODUCT} ask you when one is ready.</small>
        </span>
        <span className="row">
          <button type="button" className="text" onClick={() => focusInside(openTab('settings', 'pulls').id)}>
            Change in Settings
          </button>
          <button type="button" className="tonal" {...linkProps(source.url)}>
            Merge on GitHub
          </button>
        </span>
      </div>
    );
  }
  if (!merge) return problem ? null : <Slow text="Asking GitHub whether it can be merged…" />;
  const goesByItself = !isLeft && settings.merge === 'by-itself' && !isPaused && !problem && !merge.stops.length;
  if ((isLeft || goesByItself) && !isAsked) {
    return (
      <div className="setting">
        <span>{isLeft ? 'You left this one. It is quiet until something changes in it.' : `${PRODUCT} merges this by itself, as you chose for this project.`}</span>
        <button type="button" className="text" onClick={() => setAsked(true)}>
          {isLeft ? 'Merge it after all' : 'Merge it now'}
        </button>
      </div>
    );
  }
  return <MergeCard key={`${keyOf(source.url, merge)} ${status.is}`} pull={pull} merge={merge} login={login} />;
}

/** For the Inbox. `otherwise` is for as long as nobody knows what a merge would bring, or the user does not want Puffin to merge. */
export function MergeOf({ url, otherwise }: { url: string; otherwise: ReactNode }) {
  const { value, state } = allPulls.use({});
  if (!value && state?.is !== 'refused') return null; // In a moment.
  const pull = value?.pulls.find(({ source }) => source.url === url);
  const login = value?.places.find(({ repositoryId }) => repositoryId === pull?.repositoryId)?.login ?? null;
  return pull?.merge ? <MergeCard key={keyOf(url, pull.merge)} pull={pull} merge={pull.merge} login={login} problem={pull.problem} /> : otherwise;
}
