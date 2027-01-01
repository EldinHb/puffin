import { LOCAL, Waits } from '../../components/Waits.tsx';
import { useLayoutEffect, useRef } from 'react';
import { NOT_WHOLE } from '../../../plugins/git/contract.ts';
import { visible, type PullRequestItem, type ReviewItem } from '../../../protocol/index.ts';
import { useAnswering } from '../../chat/answering.ts';
import { Entering } from '../../chat/Entering.tsx';
import { Notice } from '../../chat/Notice.tsx';
import { Markdown } from '../../chat/markdown/Markdown.tsx';
import { Icon } from '../../components/Icon.tsx';
import { Theirs } from '../../components/Theirs.tsx';
import { arrived } from '../../lib/arrivals.ts';
import { focusInside } from '../../lib/focus.ts';
import { useStore } from '../../lib/store.ts';
import { listed, plural } from '../../lib/text.ts';
import { linkProps } from '../../shell/links.ts';
import { allPulls } from './all-pulls.ts';
import { canRead, nameOf } from './github.ts';
import { LivePull } from './LivePull.tsx';
import { Looked } from './Looked.tsx';
import { PushInstead, useTaken } from './PushToPull.tsx';
import { approve, DRAFT, drop, isOutdated, openProposal, putAway, REVIEW, reviewEdits, useCall, waitingDrafts } from './proposals.ts';
import { loginOf } from './pull-list.ts';
import { AllOfIt, useWholeChange } from './WholeChange.tsx';

// In the chat: short, with the rest in a tab beside it, as a result does with its changes.

const OFF = 'The plugin Git is off. Turn it on under Plugins to go on with this.';

/** `yes` is for a review of which the whole change is above it. `isFine`: nothing that the agent said speaks against that. `isTaken`: there is nothing to open any more. */
function Buttons({ item, kind, yes, isFine = false, isTaken = false }: { item: PullRequestItem | ReviewItem; kind: typeof DRAFT | typeof REVIEW; yes?: { login: string; commit: string } | null; isFine?: boolean; isTaken?: boolean }) {
  const { isBusy } = useCall(item.id);
  const { isInbox, give } = useAnswering();
  const row = useRef<HTMLDivElement>(null);
  const commit = yes?.commit;
  // It comes later than its card, in the place where another button stood.
  useLayoutEffect(() => {
    if (commit && row.current) arrived(row.current);
  }, [commit]);
  if (!canRead()) return <p className="dim">{OFF}</p>;
  return (
    <Waits box={row} className="row end" data-answers={yes ? '' : undefined}>
      <button type="button" className="text" aria-disabled={isBusy || undefined} onClick={() => void (isInbox ? give(item.chatId, () => putAway(item), 'Put away') : drop(item))}>
        Put away
      </button>
      <button {...LOCAL} type="button" className={isTaken || (yes && isFine) ? 'text' : 'filled'} onClick={() => focusInside(openProposal(kind, item).id)}>
        Look at it
      </button>
      {yes && item.kind === 'review' && (
        <button type="button" className={isFine ? 'filled' : 'tonal'} aria-disabled={isBusy || undefined} onClick={() => void give(item.chatId, () => approve(item, yes.commit), 'Approved')}>
          {isBusy ? 'Approving…' : `Approve as ${yes.login}`}
        </button>
      )}
    </Waits>
  );
}

export function PullRequestCard({ item }: { item: PullRequestItem }) {
  const { drafts, state, problem } = item;
  const { isBusy, problem: own } = useCall(item.id);
  const opened = drafts.flatMap(({ opened }) => opened ?? []);
  const waiting = waitingDrafts(item);
  const wrong = own ?? problem;
  const { isInbox } = useAnswering();
  const { taken } = useTaken(item.chatId, waiting, wrong, state === 'open' && canRead() && !isBusy);
  const live = opened.map((source) => <LivePull key={source.url} source={source} chatId={item.chatId} />);
  if (state !== 'open') {
    const dropped = state === 'dropped' && (
      <p className="dim">
        <Icon name="close" /> You put {opened.length ? 'the rest' : drafts.length === 1 ? 'the pull request' : 'the pull requests'} away. The work is still on {listed([...new Set(drafts.map(({ branch }) => visible(branch)))])}.
      </p>
    );
    return (
      <>
        {live}
        {(dropped || (state === 'done' && problem)) && (
          <Entering as="div" kind="rise" className="msg" id={`${item.id}-answer`}>
            {state === 'done' && problem && <Notice problem={problem} />}
            {dropped}
          </Entering>
        )}
      </>
    );
  }
  const toOpen = (
    <Entering as="section" kind="grow" className="card proposal" id={item.id} label="Pull request to open">
      <h3>
        <Icon name="merge" />
        {waiting.length === 1 ? 'Pull request to open' : `${waiting.length} pull requests to open`}
      </h3>
      {(isInbox ? drafts : waiting).map(({ repositoryId, repository, branch, base, title, opened }) => (
        <div key={repositoryId}>
          <b>{title}</b>
          <small className="dim">
            {repository}, {visible(branch)} into {visible(base)}
            {opened && '. This one is open'}
          </small>
        </div>
      ))}
      {taken.length > 0 && <PushInstead chatId={item.chatId} taken={taken} problem={wrong} isWritten />}
      {wrong && (!taken.length || wrong.code !== 'already-answered') && <Notice problem={wrong} />}
      <Buttons item={item} kind={DRAFT} isTaken={taken.length === waiting.length} />
    </Entering>
  );
  // In the Inbox only what waits for the user. In the chat those that are open have their own card already.
  return isInbox ? toOpen : <>{live}{toOpen}</>;
}

/** More than these are in its tab. */
const MOST_COMMENTS = 5;

/** `saysWhich` is for where nothing above it says which pull request this is. */
export function ReviewCard({ item, saysWhich = true }: { item: ReviewItem; saysWhich?: boolean }) {
  const { source, text, comments, posted, state, problem, isClean } = item;
  const { isInbox } = useAnswering();
  const { problem: own } = useCall(item.id);
  const isAsked = isInbox && state === 'open' && canRead();
  const read = useWholeChange(item, isAsked);
  const all = allPulls.use({}, isAsked);
  const login = loginOf(all.value?.places ?? []);
  const isEdited = useStore(reviewEdits, (all) => item.id in all);
  const wrong = own ?? problem;
  // What was shown is not what is there now. The card says so, and waits for what the agent says next.
  const isOld = isOutdated(wrong);
  const change = isOld ? undefined : read?.value;
  const yes = change?.files && change.commit && !isEdited && (all.value || all.state?.is === 'refused') ? { login, commit: change.commit } : null;
  if (state !== 'open') {
    return (
      <Entering as="div" kind="rise" className="msg" id={`${item.id}-answer`}>
        {posted ? (
          <p>
            <Icon name="check_circle" filled className="good" /> You posted a review of {nameOf(source).toLowerCase()}
            {posted.comments.length > 0 && `, with ${plural(posted.comments.length, 'comment')}`}.
          </p>
        ) : (
          <p className="dim">
            <Icon name="close" /> You put the review away. Nothing was posted.
          </p>
        )}
        {posted && (
          <button type="button" className="tonal" {...linkProps(posted.url)}>
            Open on GitHub
          </button>
        )}
      </Entering>
    );
  }
  const card = (
    <Entering as="section" kind="grow" className="card proposal" id={item.id} label="Review to look at">
      <h3>
        <Icon name="checklist" />
        {comments.length ? `The agent has ${plural(comments.length, 'comment')}` : isClean === false ? 'The agent has a remark' : 'The agent has no comments'}
      </h3>
      {saysWhich && !isInbox && (
        <div>
          <Theirs text={source.title} />
          <small className="dim">
            {nameOf(source)} in {source.repository}
          </small>
        </div>
      )}
      {text.trim() && (
        <div>
          <Markdown text={text} isStreaming={false} />
        </div>
      )}
      {comments.slice(0, MOST_COMMENTS).map(({ id, path, line, text }) => (
        <div key={id} className="remark">
          <code>
            {visible(path)}:{line}
          </code>
          <Markdown text={text} isStreaming={false} />
        </div>
      ))}
      {comments.length > MOST_COMMENTS && <p className="dim">And {comments.length - MOST_COMMENTS} more.</p>}
      <Looked item={item} />
      {change?.files && <AllOfIt files={change.files} />}
      {wrong && <Notice problem={wrong} />}
      <Buttons item={item} kind={REVIEW} yes={yes} isFine={isClean === true && !comments.length} />
    </Entering>
  );
  if (!read || isOld) return card;
  return (
    <>
      {card}
      {yes ? (
        <p className="dim">
          Approve goes out as {login}, for commit <code>{yes.commit.slice(0, 7)}</code> only. This is the whole change, so you can judge it here. What the agent wrote does not go with it.
        </p>
      ) : change?.files && isEdited ? (
        <p className="dim">You began to change this review, so it goes out from its own tab.</p>
      ) : change?.files ? null : (
        <p className="dim">You cannot approve it on this card. {change?.not ? NOT_WHOLE[change.not] : NOT_WHOLE['not-read']}</p>
      )}
    </>
  );
}
