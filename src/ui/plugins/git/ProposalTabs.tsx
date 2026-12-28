import { useEffect, type ReactNode } from 'react';
import type { TabProps } from '../../../plugin-api/index.ts';
import { toProblem, visible, type Item, type PullRequestItem, type ReviewItem } from '../../../protocol/index.ts';
import { partsOf } from '../../changes/open.ts';
import { namesOf } from '../../chat/linked.ts';
import { Notice } from '../../chat/Notice.tsx';
import { SourceLink } from '../../chat/SourceLink.tsx';
import { engineState, loadChat, useEngine } from '../../client.ts';
import { Switch } from '../../components/Switch.tsx';
import { useProblem } from '../../lib/problems.ts';
import { useStore } from '../../lib/store.ts';
import { listed, plural } from '../../lib/text.ts';
import { linkProps } from '../../shell/links.ts';
import { accounts } from './github.ts';
import { KeyNotice } from './KeyNotice.tsx';
import { Looked } from './Looked.tsx';
import { Facts, usePull, Which } from './PullFacts.tsx';
import { PushInstead, useTaken } from './PushToPull.tsx';
import { drop, editPull, editReview, forget, isOutdated, openPulls, postReview, pullEdits, pullKey, reviewEdits, reviewOf, useCall, waitingDrafts, type Says } from './proposals.ts';

const itemOf = (about: string, state = engineState()): Item | undefined => {
  const [chatId, itemId] = partsOf(about);
  return state.chats.get(chatId)?.items.find(({ id }) => id === itemId);
};

/** What was put away is gone. Of a chat that is not here as a whole yet, nobody knows. */
export function isProposalThere(about: string): boolean {
  const chat = engineState().chats.get(partsOf(about)[0]);
  const item = itemOf(about);
  if (!item) return chat?.loaded === false;
  return (item.kind === 'pull-request' || item.kind === 'review') && item.state !== 'dropped';
}

/** Of a chat that is not here as a whole yet, nobody knows whether it is open already. */
export function titleOfDraft(about: string): string {
  const item = itemOf(about);
  if (item?.kind !== 'pull-request') return 'Pull request';
  const waiting = waitingDrafts(item).length;
  if (waiting) return waiting > 1 ? `${waiting} pull requests to open` : 'Pull request to open';
  const numbers = item.drafts.flatMap(({ opened }) => opened?.number ?? []);
  return `${numbers.length > 1 ? 'Pull requests' : 'Pull request'} ${listed(numbers.map(String))}`;
}

export function titleOfReview(about: string): string {
  const item = itemOf(about);
  return item?.kind === 'review' && item.posted ? `Review of ${namesOf([item.source])}` : 'Review to look at';
}

/** The whole chat has to be here before an item in it can be shown. */
export function useItem(about: string) {
  const [chatId] = partsOf(about);
  const item = useEngine((state) => itemOf(about, state));
  const mustLoad = useEngine((state) => state.connection === 'online' && !item && state.chats.get(chatId)?.loaded === false);
  const [problem, setProblem] = useProblem();
  useEffect(() => {
    if (!mustLoad) return;
    loadChat(chatId).then(
      () => setProblem(null),
      (error: unknown) => setProblem(toProblem(error)),
    );
  }, [chatId, mustLoad, setProblem]);
  return { item, problem };
}

const Page = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="scroll" tabIndex={0} data-first role="region" aria-label={label}>
    <div className="col page source sending">{children}</div>
  </div>
);

/** Before anything is sent: as whom, and to where. */
function Sender({ repositoryId, to }: { repositoryId: string; to: string }) {
  const { value } = accounts.use({ repositoryId });
  if (value?.problem) return <Notice problem={value.problem} />;
  return (
    <p className="dim">
      Nothing is sent yet. It goes to <b>{to}</b>
      {value?.login && (
        <>
          {' '}
          as <b>{value.login}</b>
        </>
      )}
      .
    </p>
  );
}

export function DraftTab({ about }: TabProps) {
  const { item, problem } = useItem(about);
  return (
    <Page label={titleOfDraft(about)}>
      {problem && <Notice problem={problem} />}
      {item?.kind === 'pull-request' && <Drafts item={item} />}
    </Page>
  );
}

function Drafts({ item }: { item: PullRequestItem }) {
  const { isBusy, problem } = useCall(item.id);
  const waiting = waitingDrafts(item);
  const opened = item.drafts.flatMap(({ opened }) => opened ?? []);
  const wrong = problem ?? item.problem;
  const { taken, isUnsure } = useTaken(item.chatId, waiting, wrong, waiting.length > 0 && !isBusy);
  const free = waiting.filter(({ repositoryId }) => !taken.some((one) => one.repositoryId === repositoryId));
  const open = (isMeant: boolean) => void openPulls(item, isMeant, taken.length ? free.map(({ repositoryId }) => repositoryId) : undefined);
  return (
    <>
      <h2>{waiting.length > 1 ? `${waiting.length} pull requests to open` : waiting.length ? 'Pull request to open' : opened.length > 1 ? 'The pull requests are open' : 'The pull request is open'}</h2>
      {opened.map((source) => (
        <SourceLink key={source.url} source={source} />
      ))}
      {waiting.map((draft) => (
        <Draft key={draft.repositoryId} itemId={item.id} draft={draft} isBusy={isBusy} />
      ))}
      {taken.length > 0 && <PushInstead chatId={item.chatId} taken={taken} problem={wrong} isWritten />}
      {wrong && (!taken.length || wrong.code !== 'already-answered') && <KeyNotice problem={wrong} onMeant={() => open(true)} />}
      {!waiting.length && wrong?.code === 'sent-otherwise' && <NotSent item={item} />}
      {waiting.length > 0 && (
        <div className="row end">
          <button type="button" className="text" aria-disabled={isBusy || undefined} onClick={() => void drop(item)}>
            Put away
          </button>
          {free.length > 0 && !isUnsure && (
            <button type="button" className="filled" aria-disabled={isBusy || undefined} onClick={() => !isBusy && open(false)}>
              {isBusy ? 'Opening…' : free.length > 1 ? `Open ${free.length} pull requests` : taken.length ? `Open the one for ${free[0]!.repository}` : 'Open pull request'}
            </button>
          )}
        </div>
      )}
    </>
  );
}

/** What the user changed after a first try that came through. It is theirs to copy, and goes when they say so. */
function NotSent({ item: { id: itemId, drafts } }: { item: PullRequestItem }) {
  const edits = useStore(pullEdits, (all) => all);
  const kept = drafts.flatMap(({ repositoryId, repository }) => {
    const own = edits[pullKey(itemId, repositoryId)];
    return own?.title !== undefined || own?.text !== undefined ? [{ repositoryId, repository, ...own }] : [];
  });
  if (!kept.length) return null;
  return (
    <>
      {kept.map(({ repositoryId, repository, title, text }) => (
        <section key={repositoryId} className="promptform" aria-label={`What you wrote for ${repository}`}>
          <p className="dim">What you wrote for {repository}, and is not on GitHub:</p>
          {title !== undefined && <input className="input" aria-label="Title" readOnly value={title} />}
          {text !== undefined && <textarea className="input" aria-label="Text" rows={6} readOnly value={text} />}
        </section>
      ))}
      <div className="row end">
        <button type="button" className="text" onClick={() => forget(itemId)}>
          Throw this away
        </button>
      </div>
    </>
  );
}

function Draft({ itemId, draft: { repositoryId, repository, branch, base, title, text }, isBusy }: { itemId: string; draft: PullRequestItem['drafts'][number]; isBusy: boolean }) {
  const key = pullKey(itemId, repositoryId);
  const own = useStore(pullEdits, (all) => all[key]);
  return (
    <section className="promptform" aria-label={`Pull request for ${repository}`}>
      <Sender repositoryId={repositoryId} to={repository} />
      <p className="dim">
        <code>{visible(branch)}</code> into <code>{visible(base)}</code>
      </p>
      <label>
        <span>Title</span>
        <input className="input" readOnly={isBusy} value={own?.title ?? title} onChange={(event) => editPull(key, { title: event.target.value })} />
      </label>
      <label>
        <span>Text</span>
        <textarea className="input" rows={6} readOnly={isBusy} value={own?.text ?? text} onChange={(event) => editPull(key, { text: event.target.value })} />
      </label>
      <div className="setting">
        <span>Open it as a draft</span>
        <Switch isOn={own?.isDraft ?? false} label={`Open it as a draft, for ${repository}`} onChange={(isDraft) => editPull(key, { isDraft })} />
      </div>
    </section>
  );
}

export function ReviewTab({ about, isInView }: TabProps) {
  const { item, problem } = useItem(about);
  return (
    <Page label={titleOfReview(about)}>
      {problem && <Notice problem={problem} />}
      {item?.kind === 'review' && <Review item={item} isInView={isInView} />}
    </Page>
  );
}

const SAYS: Record<Says, string> = { comment: 'Only comment', approve: 'Approve', 'ask-changes': 'Ask for changes' };

/** One button sends it, and says what it does and as whom. */
const sends = (says: Says, count: number, login: string) =>
  says === 'comment' ? `${count ? `Post ${plural(count, 'comment')}` : 'Comment'} as ${login}` : `${SAYS[says]} as ${login}${count ? `, with ${plural(count, 'comment')}` : ''}`;

function Review({ item, isInView }: { item: ReviewItem; isInView: boolean }) {
  const { isBusy, problem } = useCall(item.id);
  const edit = useStore(reviewEdits, (all) => all[item.id]);
  const chat = useEngine((state) => state.chats.get(item.chatId)?.chat);
  const { source, posted, commit } = item;
  const repositoryId = chat?.repositories[0]?.repositoryId ?? null;
  const pull = usePull(source.url, repositoryId, isInView);
  const login = accounts.use({ repositoryId: repositoryId ?? '' }, isInView && repositoryId !== null).value?.login ?? 'you';
  const { says, text, comments } = reviewOf(item, edit);
  if (posted) {
    return (
      <>
        <h2>The review is posted</h2>
        <SourceLink source={source} />
        <div className="row">
          <button type="button" className="tonal" {...linkProps(posted.url)}>
            Open on GitHub
          </button>
        </div>
      </>
    );
  }
  const count = comments.filter(({ isTicked }) => isTicked).length;
  const wrong = problem ?? item.problem;
  const cannot = says === 'approve' && isOutdated(wrong);
  const tick = (id: string, isTicked: boolean) => editReview(item.id, { left: comments.filter((one) => (one.id === id ? !isTicked : !one.isTicked)).map((one) => one.id) });
  return (
    <>
      <div>
        <Which source={source} pull={pull} />
      </div>
      {pull && <Facts pull={pull} commit={commit} />}
      {commit && pull?.head && pull.head !== commit && <p role="status">There are newer commits than the agent read, so Puffin does not send an approval of this one.</p>}
      <Looked item={item} />
      <div className="row">
        <button type="button" className="tonal" {...linkProps(`${source.url}/files`)}>
          Look at the changes on GitHub
        </button>
      </div>
      {repositoryId && <Sender repositoryId={repositoryId} to={source.repository} />}
      <div className="promptform">
        <label>
          <span>About the whole</span>
          <textarea className="input" rows={2} readOnly={isBusy} value={text} onChange={(event) => editReview(item.id, { text: event.target.value })} />
        </label>
        <div className="seg" role="group" aria-label="What the review says">
          {(Object.keys(SAYS) as Says[]).map((one) => (
            <button key={one} type="button" aria-pressed={one === says} onClick={() => editReview(item.id, { says: one })}>
              {SAYS[one]}
            </button>
          ))}
        </div>
      </div>
      {comments.map(({ id, path, line, side, code, text, isTicked }) => {
        const place = `${visible(path)}:${line}`;
        return (
          <section key={id} className="promptform comment" aria-label={`Comment on ${place}`}>
            <label className="tickline">
              <input type="checkbox" aria-label={`Post the comment on ${place}`} checked={isTicked} onChange={() => tick(id, !isTicked)} />
              <code>{place}</code>
              {side === 'old' && <small className="dim">A line that is gone</small>}
            </label>
            <pre>{code}</pre>
            {isTicked && (
              <textarea className="input" rows={1} aria-label={`What to say on ${place}`} readOnly={isBusy} value={text} onChange={(event) => editReview(item.id, { texts: { ...edit?.texts, [id]: event.target.value } })} />
            )}
          </section>
        );
      })}
      {wrong && <KeyNotice problem={wrong} onMeant={() => void postReview(item, true)} />}
      <div className="row end">
        <button type="button" className="text" aria-disabled={isBusy || undefined} onClick={() => void drop(item)}>
          Put away
        </button>
        <button type="button" className="filled" aria-disabled={isBusy || cannot || undefined} onClick={() => !cannot && void postReview(item)}>
          {isBusy ? 'Posting…' : sends(says, count, login)}
        </button>
      </div>
    </>
  );
}
