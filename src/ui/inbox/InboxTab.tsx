import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReviewItem, Waiting, WaitingRow } from '../../protocol/index.ts';
import { AnsweringContext, type Answering } from '../chat/answering.ts';
import { Gist } from '../chat/Exact.tsx';
import { Notice } from '../chat/Notice.tsx';
import { useEngine } from '../client.ts';
import { Delta } from '../components/Delta.tsx';
import { Icon } from '../components/Icon.tsx';
import { Theirs } from '../components/Theirs.tsx';
import { useStore } from '../lib/store.ts';
import { useNow } from '../lib/useNow.ts';
import { cx, moment, plural } from '../lib/text.ts';
import { withoutUnseen } from '../lib/theirs.ts';
import { nameOfAuthor } from '../plugins/git/github.ts';
import { titled, usePull } from '../plugins/git/PullFacts.tsx';
import { isTabInView, workspace, type Tab } from '../panes/workspace.ts';
import { AtLimit, Card } from './Card.tsx';
import { allDone, filled, shownStretch, wantDone } from './done.ts';
import { DonePage } from './DonePage.tsx';
import { backInList, choose, chosen, deal, dealing, focusCard, go, inbox, openInLine, openLater, openStretch } from './inbox.ts';
import { openPlace, placeButton } from './open.ts';
import { find, firstOf, type Found } from './places.ts';
import { nameOfStretch } from './stretches.ts';
import { aboutOf, foundIn, iconOf, isLine, longAsked, longWait, nameOf, projectName, shortWait, titleOf } from './words.ts';

const answering: Answering = { isInbox: true, hasKeys: true, give: async (_, work, said) => void (await deal(work, said)) };

/** One thing at a time, with the same card as in its chat. The list is in the sidebar. */
export function InboxTab({ tab }: { tab: Tab }) {
  const all = useStore(inbox);
  const choice = useStore(chosen);
  const isInView = useStore(workspace, () => isTabInView(tab.id));
  const found = choice && find(all, all.there, choice);
  // Something is chosen as soon as there is something, and then stays it: what comes before it in the list does not take its place.
  const stretch = useStore(shownStretch);
  const isEmpty = !choice || (!isInView && found!.isGone);
  useEffect(() => {
    if (isEmpty && !stretch) choose(firstOf(all));
  }, [isEmpty, stretch, all]);

  const scroller = useRef<HTMLDivElement>(null);
  const id = found ? (found.one?.id ?? found.row.id) : stretch && `${stretch.since}`;
  const isBusy = useStore(dealing, (all) => all[id ?? '']?.isBusy ?? false);
  useLayoutEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0;
  }, [id]);

  return (
    <div className="inbox">
      {found && <Bar found={found} />}
      <div ref={scroller} className={cx('scroll', !found && !stretch && 'empty')} tabIndex={0} role="region" aria-label={stretch ? 'What was done' : 'What waits for you'} data-first>
        {found ? (
          <AnsweringContext value={answering}>
            <div className="col page" key={id} aria-busy={isBusy}>
              {found.one ? <One one={found.one} row={found.row} isInView={isInView} tabId={tab.id} /> : <Line row={found.row} />}
              <End id={id!} isGone={found.isGone} />
            </div>
          </AnsweringContext>
        ) : stretch ? (
          <DonePage key={id} stretch={stretch} />
        ) : (
          <Empty />
        )}
      </div>
    </div>
  );
}

/** Nothing waits. When agents did something without the user, it says that and where it is. */
function Empty() {
  const now = useNow();
  const summary = useEngine((state) => state.summary);
  const { done } = useStore(allDone);
  useEffect(wantDone, []);
  const [newest] = filled(done ?? [], now);
  const hasDone = summary !== null && newest !== undefined;
  const since = hasDone && nameOfStretch({ since: summary.since, until: null }, now);
  return (
    <>
      <Icon name="inbox" />
      <h2>Nothing waits for you</h2>
      {hasDone ? (
        <p>
          {since} agents did {summary.done ? plural(summary.done, 'thing') : 'nothing'} without you.{summary.isOn && ` The next summary comes ${moment(summary.next, 'long')}.`}
        </p>
      ) : (
        <p>Questions of agents, approvals and finished work come here, from every chat. You can answer most of them here.</p>
      )}
      {newest && (
        <button type="button" className="tonal" data-steps onClick={() => (openStretch(newest), focusCard())}>
          See what was done
        </button>
      )}
    </>
  );
}

/** It never moves, so that Later and Open are always in one place. */
function Bar({ found }: { found: Found }) {
  const { one, place, rows, isLater, isTime, isGone } = found;
  const button = one && placeButton(one);
  return (
    <div className="inbar" role="toolbar" data-steps aria-label="What is shown">
      <span>{isLater ? 'Later' : isGone ? 'Settled' : isTime ? 'When you have time' : `${place + 1} of ${rows.length}`}</span>
      <button type="button" className="icon" aria-label="Previous" data-tip="Previous (K)" onClick={() => go(-1)}>
        <Icon name="arrow_upward" />
      </button>
      <button type="button" className="icon" aria-label="Next" data-tip="Next (J)" onClick={() => go(1)}>
        <Icon name="arrow_downward" />
      </button>
      <span className="grow" />
      {isLater ? (
        <button type="button" className="text" onClick={() => void backInList()}>
          Back in the list
        </button>
      ) : (
        !isGone && (
          <button type="button" className="text" data-letter="L" aria-keyshortcuts="L" aria-haspopup="menu" onClick={(event) => openLater(event.currentTarget)}>
            Later <kbd aria-hidden="true">L</kbd>
          </button>
        )
      )}
      {button && (
        <button type="button" className="text" data-letter="O" aria-keyshortcuts="O" onClick={() => openPlace(one)}>
          {button} <kbd aria-hidden="true">O</kbd>
        </button>
      )}
    </div>
  );
}

/** What it is about, since when, and the thing itself. */
function One({ one, row, isInView, tabId }: { one: Waiting; row: WaitingRow; isInView: boolean; tabId: string }) {
  const now = useNow();
  const title = useEngine(() => aboutOf(one)) || nameOf(one);
  const project = useEngine(() => projectName(one.projectId));
  const what = one.chatId ? 'Chat' : one.kind === 'plugin' && one.wait?.opens ? 'Schedule' : 'GitHub';
  const at = row.all.findIndex(({ id }) => id === one.id);
  const review = one.item?.kind === 'review' ? one.item : null;
  const about = review?.source ?? one.wait?.source;
  const source = about ?? (one.item?.kind === 'watch' ? one.item.source : null);
  const repositoryId = useEngine((state) => state.chats.get(one.chatId ?? '')?.chat.repositories[0]?.repositoryId ?? null);
  const pull = usePull(about?.url ?? '', repositoryId, isInView && about !== undefined);
  // Nobody waits for it while the agent works on.
  const isWaited = useStore(inbox, ({ whenTime }) => !whenTime.some(({ all }) => all.some(({ id }) => id === one.id)));
  return (
    <>
      <div className="where-from">
        <h2>
          <bdi>{about ? titled(about, pull) : one.wait && !one.wait.opens ? one.wait.title : title}</bdi>
        </h2>
        {source && (
          <p className="quoted">
            <Theirs text={source.title} />
          </p>
        )}
        <p className="dim">{[review ? 'Reviewed by an agent' : what, project, isWaited ? longWait(one.since, now) : longAsked(one.since, now), isLine(row) && `${at + 1} of ${row.all.length} in this line`].filter(Boolean).join(' · ')}</p>
      </div>
      <Card one={one} isInView={isInView} tabId={tabId} />
      {isLine(row) && (
        <div className="row">
          <button type="button" className="text" onClick={() => openInLine(null)}>
            Back to the line
          </button>
        </div>
      )}
    </>
  );
}

/** What tells it from the others in its line. */
function Asks({ one }: { one: Waiting }) {
  return one.item?.kind === 'approval' ? <Gist item={one.item} /> : <bdi>{nameOf(one)}</bdi>;
}

/** With what the agent found, so that the user can choose where to begin. */
function ReviewRow({ one, item }: { one: Waiting; item: ReviewItem }) {
  const pull = usePull(item.source.url, null);
  const said = item.comments[0]?.text ?? item.text;
  return (
    <button type="button" className="rowbtn" onClick={() => openInLine(one)}>
      <Icon name="merge" />
      <span className="t">
        <b>{nameOf(one)}</b>
        <small>
          {item.source.number}
          {pull && ` of ${nameOfAuthor(pull)}`}
          {pull?.lines && (
            <>
              {' · '}
              <Delta {...pull.lines} />
            </>
          )}
          {said.trim() && (
            <>
              {' · '}
              <bdi>{withoutUnseen(said).trim()}</bdi>
            </>
          )}
        </small>
      </span>
      <span className="found">{foundIn(item)}</span>
    </button>
  );
}

/** Three or more of a kind. There is no yes to all of them. */
function Line({ row }: { row: WaitingRow }) {
  const now = useNow();
  const project = useEngine(() => projectName(row.projectId));
  return (
    <>
      <div className="where-from">
        <h2>{titleOf(row)}</h2>
        <p className="dim">{[project, `the oldest ${longWait(row.since, now)}`].filter(Boolean).join(' · ')}</p>
      </div>
      {row.all[0]?.limit ? (
        <AtLimit all={row.all} />
      ) : (
        <div className="row">
          <button type="button" className="filled" data-opens onClick={() => openInLine(row.all[0]!)}>
            Start with the first
          </button>
        </div>
      )}
      <div className="bundle">
        {row.all.map((one) => one.item?.kind === 'review' ? <ReviewRow key={one.id} one={one} item={one.item} /> : (
          <button key={one.id} type="button" className="rowbtn" onClick={() => openInLine(one)}>
            <Icon name={iconOf(one)} />
            <span className="t">
              <b>
                <bdi>{one.wait?.source ? nameOf(one) : aboutOf(one) || nameOf(one)}</bdi>
              </b>
              {!one.limit && <small>{one.wait?.source ? `${one.wait.source.number} · ${one.wait.title}` : <Asks one={one} />}</small>}
            </span>
            <time>{shortWait(one.since, now)}</time>
          </button>
        ))}
      </div>
      {row.kind !== 'agent-limit' && <p className="dim">{plural(row.all.length, 'thing')} of one kind in one project are one line in the Inbox, and count as one.</p>}
    </>
  );
}

const SOON = 300;

/** Below the card: what went wrong with the answer, or that there is nothing to answer any more. */
function End({ id, isGone }: { id: string; isGone: boolean }) {
  const problem = useStore(dealing, (all) => all[id]?.problem);
  if (isGone) return <Settled />;
  return problem && <Notice problem={problem} />;
}

/** In a moment, because an answer from here takes the next one in view. */
function Settled() {
  const [isShown, setShown] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), SOON);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div className="row settled" role="status">
      {isShown && (
        <>
          <span>This is settled already.</span>
          <button type="button" className="tonal" data-steps onClick={() => go(1)}>
            Next
          </button>
        </>
      )}
    </div>
  );
}
