import { useCallback, useEffect, useRef, useState } from 'react';
import type { CallResult, TabProps } from '../../../plugin-api/index.ts';
import type { git, PullRequest } from '../../../plugins/git/contract.ts';
import { toProblem } from '../../../protocol/index.ts';
import { Markdown } from '../../chat/markdown/Markdown.tsx';
import { Notice } from '../../chat/Notice.tsx';
import { onBack, useEngine } from '../../client.ts';
import { Icon } from '../../components/Icon.tsx';
import { useProblem } from '../../lib/problems.ts';
import { Theirs } from '../../components/Theirs.tsx';
import { cx, listed, plural, when } from '../../lib/text.ts';
import { linkProps } from '../../shell/links.ts';
import { Slow } from '../Refused.tsx';
import { allPulls } from './all-pulls.ts';
import { learn, nameOf, nameOfAuthor, pulls, read, talkAbout } from './github.ts';
import { PullCard, PullPart } from './PullPart.tsx';
import { Elsewhere, Thread } from './Thread.tsx';
import { ThreadReply } from './ThreadReply.tsx';
import { WatchPart } from './WatchPanel.tsx';
import { agentNow, startReview, useCall } from './proposals.ts';

type Read = CallResult<typeof git, 'read'>;

/** An issue or a pull request, as others wrote it, and what an agent can do with it. */
export function SourceTab({ about: url, isInView }: TabProps) {
  const [seen, setSeen] = useState<Read | null>(null);
  const [problem, setProblem] = useProblem();
  const [isLooking, setLooking] = useState(false);
  const isAsking = useRef(false);
  const [isFilling, setFilling] = useState(false);

  const look = useCallback(async () => {
    if (isAsking.current) return;
    isAsking.current = true;
    try {
      const found = await read(url);
      learn(found.source);
      setSeen(found);
      setProblem(null);
    } catch (error) {
      setProblem(toProblem(error));
    } finally {
      isAsking.current = false;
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
  const place = all?.places.find(({ repositoryId }) => repositoryId === seen?.repositoryId);
  const isOn = any !== undefined && place?.settings.isOn === true;
  return (
    <div className="scroll" tabIndex={0} data-first role="region" aria-label={source ? nameOf(source) : 'From GitHub'}>
      <div className="col page source">
        {source && (
          <>
            <div>
              {source.kind === 'pull-request' ? (
                <>
                  <h2>{seen.isMine ? `Your pull request ${source.number}` : `Pull request ${source.number} of ${nameOfAuthor(seen)}`}</h2>
                  <p className="quoted">
                    <Theirs text={source.title} />
                  </p>
                  <p className="dim">In {source.repository}</p>
                </>
              ) : (
                <>
                  <h2>{source.title}</h2>
                  <p className="dim">
                    {nameOf(source)} in {source.repository}
                  </p>
                </>
              )}
              <p className="dim">
                Opened by <b>{nameOfAuthor(seen)}</b> · {when(seen.at)}
              </p>
            </div>
            {isPull && (any ? <Facts pull={any} /> : seen.repositoryId && isInView && <PullFacts repositoryId={seen.repositoryId} url={source.url} />)}
            {any && (isOn || !any.isMine) && any.state === 'open' && <PullPart pull={any} isOn={isOn} />}
            {any?.chat?.itemId && <PullCard key={any.chat.itemId} chatId={any.chat.chatId} itemId={any.chat.itemId} />}
          </>
        )}
        {problem && <Notice problem={problem} />}
        {!seen && !problem && <Slow text="Asking GitHub…" />}
        <div className="row">
          {source && seen.repositoryId && (
            <button type="button" className="filled" onClick={() => talkAbout(source, seen.repositoryId!)}>
              Start a chat about this
            </button>
          )}
          {isPull && !any && seen?.repositoryId && isInView && <ReviewButton repositoryId={seen.repositoryId} url={url} />}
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
                <Thread key={id} path={path} line={line} isSolved={isSolved} more={more} url={url} said={said.map((one) => ({ ...one, by: nameOfAuthor(one), when: when(one.at) }))}>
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

const REVIEWS: Record<PullRequest['review'], string | null> = { none: null, asked: 'A review is asked', approved: 'Approved', 'changes-asked': 'Changes are asked' };
const CHECKS: Record<PullRequest['checks'], string | null> = { none: null, running: 'Checks run now', passed: 'Checks passed', failed: 'Checks failed' };
const STATES: Record<PullRequest['state'], string | null> = { open: null, merged: 'Merged', closed: 'Closed' };

function PullFacts({ repositoryId, url }: { repositoryId: string; url: string }) {
  const pull = pulls.use({ repositoryId }).value?.pulls.find(({ source }) => source.url === url);
  return pull ? <Facts pull={pull} /> : null;
}

function Facts({ pull: { branch, base, isDraft, state, review, checks, openComments, isMine } }: { pull: Pick<PullRequest, 'branch' | 'base' | 'isDraft' | 'state' | 'review' | 'checks' | 'openComments' | 'isMine'> }) {
  const facts = [STATES[state], isDraft && 'Draft', review === 'asked' && !isMine ? 'Your review is asked' : REVIEWS[review], CHECKS[checks], openComments > 0 && `${plural(openComments, 'open comment')}`].filter(Boolean);
  return (
    <p className="facts">
      <span>
        <code>{branch}</code> into <code>{base}</code>
      </span>
      {facts.map((fact) => (
        <span key={String(fact)}>{fact}</span>
      ))}
    </p>
  );
}
