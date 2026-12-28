import { useCallback, useEffect, useRef, useState } from 'react';
import type { CallResult, TabProps } from '../../../plugin-api/index.ts';
import type { AnyPull, git } from '../../../plugins/git/contract.ts';
import { toProblem, type Source } from '../../../protocol/index.ts';
import { openChat } from '../../chat/actions.ts';
import { Markdown } from '../../chat/markdown/Markdown.tsx';
import { Notice } from '../../chat/Notice.tsx';
import { onBack, useEngine } from '../../client.ts';
import { Icon } from '../../components/Icon.tsx';
import { focusInside } from '../../lib/focus.ts';
import { useProblem } from '../../lib/problems.ts';
import { Theirs } from '../../components/Theirs.tsx';
import { cx, listed, plural, when } from '../../lib/text.ts';
import { linkProps } from '../../shell/links.ts';
import { Slow } from '../Refused.tsx';
import { allPulls, hasReply } from './all-pulls.ts';
import { BeforeCard } from './BeforeCard.tsx';
import { learn, nameOf, nameOfAuthor, pulls, read } from './github.ts';
import { addToChat, chatName, talkAbout, useChatFor } from './linking.ts';
import { isFreeToMerge, MergePart } from './MergeCard.tsx';
import { Facts, usePull } from './PullFacts.tsx';
import { PullCard, PullPart } from './PullPart.tsx';
import { Elsewhere, Thread } from './Thread.tsx';
import { ThreadReply } from './ThreadReply.tsx';
import { WatchPart } from './WatchPanel.tsx';
import { WentBackNote } from './WentBackNote.tsx';
import { agentNow, openProposal, REVIEW, startReview, useCall } from './proposals.ts';

type Read = CallResult<typeof git, 'read'>;

/** An issue or a pull request, as others wrote it, and what an agent can do with it. */
export function SourceTab({ about: url, isInView }: TabProps) {
  const [seen, setSeen] = useState<Read | null>(null);
  const [problem, setProblem] = useProblem();
  const [isLooking, setLooking] = useState(false);
  const asking = useRef<'no' | 'yes' | 'again'>('no');
  const [isFilling, setFilling] = useState(false);

  const isAgain = () => asking.current === 'again';
  const look = useCallback(async () => {
    if (asking.current !== 'no') return void (asking.current = 'again'); // What is on its way can be from before the change.
    asking.current = 'yes';
    try {
      do {
        asking.current = 'yes';
        const found = await read(url);
        learn(found.source);
        setSeen(found);
        setProblem(null);
      } while (isAgain());
    } catch (error) {
      setProblem(toProblem(error));
    } finally {
      asking.current = 'no';
    }
  }, [url, setProblem]);
  const lookAgain = async () => {
    setLooking(true);
    await look();
    setLooking(false);
  };
  // Others write on while it is not in view.
  useEffect(() => {
    if (!isInView) return;
    const timer = setTimeout(() => void look());
    return () => clearTimeout(timer);
  }, [isInView, look]);
  useEffect(() => onBack(() => void look()), [look]);

  const source = seen?.source;
  const isPull = source?.kind === 'pull-request';
  // In a repository that agents may not know, or before the list is there, only GitHub's own page counts.
  const all = allPulls.use({}, isInView && isPull).value;
  const any = isPull ? all?.pulls.find((one) => one.source.url === source.url) : undefined;
  // One repository can be in two folders, and this one is where agents work on it.
  const place = all?.places.find(({ repositoryId }) => repositoryId === (any?.repositoryId ?? seen?.repositoryId));
  const pull = usePull(isPull ? source.url : '', isPull ? seen!.repositoryId : null, isInView && isPull);
  // What is said there is read again when the list shows that something happened.
  const facts = any && [any.updatedAt, any.head, any.state, any.review, any.openComments, any.status.is].join();
  const before = useRef(facts);
  useEffect(() => {
    const isNew = before.current !== undefined && facts !== undefined && facts !== before.current;
    before.current = facts ?? before.current;
    if (isNew) void look();
  }, [facts, look]);
  const isOn = any !== undefined && place?.settings.isOn === true;
  const review = !isOn && any && !any.isMine && any.chat && (any.status.is === 'reviews' || any.status.is === 'reviewed') ? any : null;
  return (
    <div className="scroll" tabIndex={0} data-first role="region" aria-label={source ? nameOf(source) : 'From GitHub'}>
      <div className="col page source">
        {source && (
          <>
            <div>
              <h2>{seen.isMine ? `Your ${nameOf(source).toLowerCase()}` : `${nameOf(source)} of ${nameOfAuthor(seen)}`}</h2>
              <p className="quoted">
                <Theirs text={source.title} />
              </p>
              <p className="dim">In {source.repository}</p>
              <p className="dim">
                Opened by <b>{nameOfAuthor(seen)}</b> · {when(seen.at)}
              </p>
            </div>
            {pull && <Facts pull={pull} />}
            {any && place && any.state === 'open' && <MergePart pull={any} place={place} isPaused={all!.isPaused} />}
            {any && isOn && any.state === 'open' && <PullPart pull={any} isPaused={all!.isPaused} place={place} />}
            {place && isOn && place.wentBack?.source?.url === source.url && <WentBackNote place={place} isAt="pull" />}
            {any?.before && any.state === 'open' && any.own?.does !== 'nothing' && <BeforeCard pull={any} before={any.before} />}
            {review && <ReviewThere pull={review} />}
            {any?.chat?.itemId && !review && <PullCard key={any.chat.itemId} chatId={any.chat.chatId} itemId={any.chat.itemId} />}
          </>
        )}
        {problem && <Notice problem={problem} />}
        {!seen && !problem && <Slow text="Asking GitHub…" />}
        <div className="row">
          {source && seen.repositoryId && (
            <button type="button" className={any && isFreeToMerge(any) ? 'tonal' : 'filled'} onClick={() => talkAbout(source, seen.repositoryId!)}>
              Start a chat about this
            </button>
          )}
          {source && seen.repositoryId && <AddToChat source={source} repositoryIds={seen.repositoryIds ?? [seen.repositoryId]} />}
          {isPull && !isOn && (!review || review.isOfEarlier) && seen?.repositoryId && isInView && <ReviewButton repositoryId={seen.repositoryId} url={url} />}
          <button type="button" className="text" {...linkProps(url)}>
            Open on GitHub
          </button>
          <button type="button" className={cx('icon', isLooking && 'turning')} aria-label="Look again" data-tip="Look again" aria-disabled={isLooking || undefined} onClick={() => void lookAgain()}>
            <Icon name="sync" />
          </button>
        </div>
        {source && isPull && !isOn && seen.repositoryId && (isInView || isFilling) && <WatchPart repositoryId={seen.repositoryId} url={source.url} threads={seen.threads} isOpen={isFilling} setOpen={setFilling} />}
        {source && !seen.repositoryId && <p className="dim">Puffin does not know a folder with this repository. Open that folder first, and an agent can work on it.</p>}
        {seen && (
          <>
            {seen.text.trim() ? (
              <article className="said" aria-label="The text">
                <Markdown text={seen.text} isStreaming={false} />
              </article>
            ) : (
              <p className="dim">Nobody wrote a text with it.</p>
            )}
            <Older notShown={seen.notShown} url={url} />
            {seen.threads.map((thread) => {
              const { id, path, line, isSolved, more, said } = thread;
              return (
                <Thread key={id} path={path} line={line} isSolved={isSolved} startsOpen={hasReply(url, id)} more={more} url={url} said={said.map((one) => ({ ...one, by: nameOfAuthor(one), when: when(one.at) }))}>
                  {isPull && <ThreadReply url={url} thread={thread} login={place?.login ?? null} onChanged={look} />}
                </Thread>
              );
            })}
          </>
        )}
      </div>
    </div>
  );
}

function Older({ notShown: { comments, reviews, threads }, url }: { notShown: Read['notShown']; url: string }) {
  const older = [comments && plural(comments, 'comment'), reviews && plural(reviews, 'review'), threads && `${plural(threads, 'thread')} on code`].filter((one) => one !== 0);
  return older.length > 0 && <Elsewhere url={url}>{`Older ones are not shown: ${listed(older)}.`}</Elsewhere>;
}

/** Beside what is linked there already. Only there when a chat is open that this can go with. */
function AddToChat({ source, repositoryIds }: { source: Source; repositoryIds: string[] }) {
  const tab = useChatFor(repositoryIds);
  return (
    tab && (
      <button type="button" className="tonal" data-tip={`It goes with your next message in ${chatName(tab)}`} onClick={() => addToChat(tab, source)}>
        Add to the chat
      </button>
    )
  );
}

/** The review that the user began. There is one at a time, because each could be posted. */
function ReviewThere({ pull: { chat, status, isOfEarlier } }: { pull: AnyPull }) {
  const { chatId, itemId } = chat!;
  const comments = status.is === 'reviewed' ? status.comments : 0;
  return (
    <div className="setting" role="group" aria-label="Its review">
      <span role="status">
        {itemId ? `A review of it waits for you${comments ? `, with ${plural(comments, 'comment')}` : ''}` : 'An agent writes a review of it'}
        {isOfEarlier && <small className="dim">There is something newer in the pull request since then. You can start a new review, which takes the place of this one.</small>}
      </span>
      <button type="button" className={isOfEarlier ? 'text' : 'tonal'} onClick={() => focusInside((itemId ? openProposal(REVIEW, { chatId, id: itemId }) : openChat(chatId)).id)}>
        Look at the review
      </button>
    </div>
  );
}

/** The agent reads and proposes. What it says is posted only after the user looked at it. */
function ReviewButton({ repositoryId, url }: { repositoryId: string; url: string }) {
  const pull = pulls.use({ repositoryId }).value?.pulls.find(({ source }) => source.url === url);
  const { isBusy, problem } = useCall(url);
  useEngine((state) => state.agents);
  const now = agentNow();
  if (!pull || pull.state !== 'open' || pull.isMine || !now) return null;
  return (
    <>
      <button type="button" className="tonal" data-tip="It proposes comments, and you choose what is posted" aria-disabled={isBusy || undefined} onClick={() => void startReview(pull)}>
        Review it with {now.agent.name}
      </button>
      {problem && <Notice problem={problem} />}
    </>
  );
}
