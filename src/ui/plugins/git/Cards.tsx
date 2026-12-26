import type { PullRequestItem, ReviewItem } from '../../../protocol/index.ts';
import { Entering } from '../../chat/Entering.tsx';
import { Notice } from '../../chat/Notice.tsx';
import { SourceLink } from '../../chat/SourceLink.tsx';
import { Icon } from '../../components/Icon.tsx';
import { focusInside } from '../../lib/focus.ts';
import { listed, plural } from '../../lib/text.ts';
import { linkProps } from '../../shell/links.ts';
import { canRead, nameOf } from './github.ts';
import { DRAFT, drop, openProposal, REVIEW, useCall, waitingDrafts } from './proposals.ts';

// In the chat: short, with the rest in a tab beside it, as a result does with its changes.

const OFF = 'The plugin Git is off. Turn it on under Plugins to go on with this.';

function Buttons({ item, kind }: { item: PullRequestItem | ReviewItem; kind: typeof DRAFT | typeof REVIEW }) {
  const { isBusy } = useCall(item.id);
  if (!canRead()) return <p className="dim">{OFF}</p>;
  return (
    <div className="row end">
      <button type="button" className="text" aria-disabled={isBusy || undefined} onClick={() => void drop(item)}>
        Put away
      </button>
      <button type="button" className="filled" onClick={() => focusInside(openProposal(kind, item).id)}>
        Look at it
      </button>
    </div>
  );
}

export function PullRequestCard({ item }: { item: PullRequestItem }) {
  const { drafts, state, problem } = item;
  const { problem: own } = useCall(item.id);
  const opened = drafts.flatMap(({ opened }) => opened ?? []);
  if (state !== 'open') {
    return (
      <Entering as="div" kind="rise" className="msg" id={`${item.id}-answer`}>
        {opened.length > 0 && (
          <p>
            <Icon name="check_circle" filled className="good" /> {opened.length === 1 ? 'The pull request is open.' : `${opened.length} pull requests are open.`}
          </p>
        )}
        {opened.map((source) => (
          <SourceLink key={source.url} source={source} />
        ))}
        {state === 'dropped' && (
          <p className="dim">
            <Icon name="close" /> You put {opened.length ? 'the rest' : drafts.length === 1 ? 'the pull request' : 'the pull requests'} away. The work is still on {listed([...new Set(drafts.map(({ branch }) => branch))])}.
          </p>
        )}
      </Entering>
    );
  }
  const waiting = waitingDrafts(item);
  return (
    <Entering as="section" kind="grow" className="card proposal" id={item.id} label="Pull request to open">
      <h3>
        <Icon name="merge" />
        {waiting.length === 1 ? 'Pull request to open' : `${waiting.length} pull requests to open`}
      </h3>
      {drafts.map(({ repositoryId, repository, branch, base, title, opened }) => (
        <div key={repositoryId}>
          <b>{title}</b>
          <small className="dim">
            {repository}, {branch} into {base}
            {opened && '. This one is open'}
          </small>
        </div>
      ))}
      {(own ?? problem) && <Notice problem={(own ?? problem)!} />}
      <Buttons item={item} kind={DRAFT} />
    </Entering>
  );
}

export function ReviewCard({ item }: { item: ReviewItem }) {
  const { source, comments, posted, state, problem } = item;
  const { problem: own } = useCall(item.id);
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
  return (
    <Entering as="section" kind="grow" className="card proposal" id={item.id} label="Review to post">
      <h3>
        <Icon name="checklist" />
        Review to post
      </h3>
      <div>
        <b>{source.title}</b>
        <small className="dim">
          {nameOf(source)} in {source.repository}, {comments.length ? plural(comments.length, 'comment') : 'no comments on lines'}
        </small>
      </div>
      {(own ?? problem) && <Notice problem={(own ?? problem)!} />}
      <Buttons item={item} kind={REVIEW} />
    </Entering>
  );
}
