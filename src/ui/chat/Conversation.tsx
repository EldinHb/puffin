import { memo, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react';
import type { ChatState, Item, Problem, StepItem, TextItem, Turn } from '../../protocol/index.ts';
import { isUnhurried, sourcesOf, teamAsks, waitsForUser } from '../../protocol/index.ts';
import { useEngine } from '../client.ts';
import { Icon } from '../components/Icon.tsx';
import { markSeen } from '../lib/motion.ts';
import { withoutFix } from '../lib/problems.ts';
import { useStore } from '../lib/store.ts';
import { studioOf } from '../studio/studio.ts';
import { PullRequestCard, ReviewCard } from '../plugins/git/Cards.tsx';
import { cardId, LivePull, useChatPulls, WorkDone, type ChatPull } from '../plugins/git/LivePull.tsx';
import { MergeAbove } from '../plugins/git/MergeCard.tsx';
import { CameIn, Round, WatchCard } from '../plugins/git/WatchCards.tsx';
import { FromTeam, TeamStopped } from '../team/AtWork.tsx';
import { Look } from '../team/Look.tsx';
import { askerOf } from '../team/members.ts';
import { TeamProposal } from '../team/Proposal.tsx';
import { goingOn, goOn, problems } from './actions.ts';
import { Allowed, Approval, AskedRepository, Limit, Plan, Question } from './Ask.tsx';
import { GoesOn, WaysOn } from './AtLimit.tsx';
import { askRows, useOnScreen, wanted } from './asks.ts';
import { Entering } from './Entering.tsx';
import { Exact } from './Exact.tsx';
import { KeepInView } from './KeepInView.tsx';
import { Markdown } from './markdown/Markdown.tsx';
import { Notice } from './Notice.tsx';
import { Result } from './Result.tsx';
import { useReplaced } from './replaced.ts';
import { dealings, rewind, undoRewind } from './results.ts';
import { Saved } from './Saved.tsx';
import { PointedNote } from './PointedNote.tsx';
import { SentFiles } from './Files.tsx';
import { RepliesTo } from './RepliesTo.tsx';
import { SentLinks } from './Linked.tsx';
import { askedIn, openResultOf, workOf } from './stands.ts';
import { isAfter, isAtWork, otherModels, saidIn, turnsOf, whyUnanswered, type TurnView } from './turns.ts';
import { useStickyScroll } from './useStickyScroll.ts';
import { Work } from './Work.tsx';

/** A long chat starts with its last turns. Earlier ones are added this many at a time while you scroll up. */
const TURNS_AT_ONCE = 30;

export interface ConversationHandle {
  toEnd(): void;
}

/**
 * All that was said and done in a chat. Draw it only once the whole chat is here.
 * `isAllNew`: the chat began in front of the user, so its first message enters too.
 */
export function Conversation({ chat, isAllNew, ref }: { chat: ChatState; isAllNew: boolean; ref: Ref<ConversationHandle> }) {
  const { scroller, content, toEnd, holdPlace, hasNew } = useStickyScroll(isAtWork(chat));
  useImperativeHandle(ref, () => ({ toEnd }));
  const [stableToEnd] = useState(() => toEnd); // It only reads refs, and a turn is not drawn again for it.
  const views = turnsOf(chat);
  const isAlone = chat.chat.byItself !== undefined;
  // The copies of a team cannot go back together to a moment within it. One that has to go on goes as a whole.
  const { team } = chat.chat;
  const teamTurn = team?.state === 'stopped' && chat.items.find(({ id }) => id === team.itemId)?.turnId;
  const lastBefore = teamTurn ? chat.turns.find(({ id }) => id === teamTurn)?.number : undefined;
  const asked = teamAsks(chat);
  const canRewind = !isAlone && !isAtWork(chat) && chat.chat.repositories.some(({ worktree }) => worktree);
  // The ids as one text, so that no turn is drawn again while they stay the same.
  const kept = isAlone ? null : (chat.chat.inView ?? []).map(({ itemId }) => itemId).join(' ');
  const [hidden, setHidden] = useState(() => {
    // What is here already does not enter; only what comes after this does.
    if (!isAllNew) markSeen([...keysOf(views), ...asked.map(({ id }) => id)]);
    return Math.max(0, views.length - TURNS_AT_ONCE);
  });

  const pulls = useChatPulls(chat);
  // What the user goes to can be further back than what is drawn.
  const target = useStore(wanted, (one) => (one?.chatId === chat.chat.id ? one.itemId : null));
  // The card of a pull request stands below a turn, or in the one that opened it.
  const pullAt = pulls.cards.find(({ url }) => target === cardId(url));
  const targetAt = target
    ? views.findIndex(({ turn, items }) => target === `${turn.id}-end` || turn.id === pullAt?.turnId || items.some((item) => target === item.id || target.startsWith(`${item.id}-`) || (item.kind === 'pull-request' && item.drafts.some(({ opened }) => opened && opened.url === pullAt?.url))))
    : -1;
  if (targetAt >= 0 && targetAt < hidden) setHidden(targetAt);
  // What can be accepted, and where Continue stands. The line above the reply box says the same while it is off screen.
  const resultId = openResultOf(chat)?.id;
  const isRefused = useStore(dealings, (all) => Boolean(resultId && all[resultId]?.problem));
  const isPlugin = useEngine((state) => studioOf(chat.chat.id, state) !== undefined);
  const { team: working, result, stop } = workOf(chat, isPlugin, isRefused);
  // Those that no card of the chat opened stand where their work was accepted, and else at the end.
  const elsewhere = pulls.cards.filter(({ isOpened }) => !isOpened);
  const turnIds = new Set(views.map(({ turn }) => turn.id));
  const atEnd = elsewhere.filter(({ turnId }) => turnId === null || !turnIds.has(turnId));
  const reach = [working?.place, result?.place, stop?.place, ...pulls.cards.map(({ url }) => cardId(url)), pulls.done && `${chat.chat.id}-work-done`].filter((id): id is string => Boolean(id));
  useOnScreen(chat.chat.id, [...(isAlone ? [] : askRows(chat).map(({ id }) => id)), ...reach], hidden, scroller);

  // What a way back did, and how to undo it, stands at the end.
  const { rewoundAt } = chat.chat;
  const replaced = useReplaced(chat);
  const lastTold = Math.max(rewoundAt ?? 0, replaced?.at ?? 0);
  const toldBefore = useRef(lastTold);
  useLayoutEffect(() => {
    if (lastTold > toldBefore.current) toEnd();
    toldBefore.current = lastTold;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the rest only reads refs
  }, [lastTold]);

  // Adds earlier turns without moving what is on screen.
  const top = useRef<HTMLDivElement>(null);
  const restorePlace = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    restorePlace.current?.();
    restorePlace.current = null;
    if (!hidden) return;
    const watcher = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        restorePlace.current = holdPlace();
        setHidden(Math.max(0, hidden - TURNS_AT_ONCE));
      },
      { root: scroller.current, rootMargin: '1500px 0px 0px' },
    );
    watcher.observe(top.current!);
    return () => watcher.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the rest only reads refs
  }, [hidden]);

  return (
    // The card of the chat has the merge, so the card of an agent does not have it a second time.
    <MergeAbove value>
      <div className="scroll" ref={scroller} tabIndex={0} role="region" aria-label="Chat">
        <div className="col" ref={content}>
          <div ref={top} />
          {views.slice(hidden).map((view, index, shown) => (
            <TurnBlock key={view.turn.id} view={view} isLast={!isAlone && index === shown.length - 1} canContinue={stop?.turnId === view.turn.id} goesOnWith={goesOnWith(chat, view.turn, views[hidden + index - 1]?.turn)} canRewind={canRewind && (lastBefore === undefined || view.turn.number <= lastBefore)} kept={kept} toEnd={stableToEnd} pulls={JSON.stringify(elsewhere.filter(({ turnId }) => turnId === view.turn.id).map(({ source }) => source))} />
          ))}
          {asked.map((item) => (
            <Approval key={item.id} item={item} unanswered="" from={askerOf(chat, item)} />
          ))}
          {stop && stop.turnId === null && <TeamStopped chatId={chat.chat.id} toEnd={stableToEnd} />}
          {atEnd.map(({ source }) => (
            <LivePull key={source.url} source={source} chatId={chat.chat.id} />
          ))}
          {pulls.done && <WorkDone chatId={chat.chat.id} done={pulls.done} />}
          {rewoundAt !== null && <Rewound key={rewoundAt} chatId={chat.chat.id} at={rewoundAt} />}
          {replaced && (
            <div className="msg">
              <Saved files={replaced.files} what={(path) => <>You changed {path} in the copy of this chat. It went back to the version of the agent,</>} />
            </div>
          )}
        </div>
      </div>
      {hasNew && (
        <div className="newest">
          <button
            type="button"
            className="icon"
            aria-label="To the newest"
            data-tip="To the newest"
            onClick={() => {
              scroller.current?.focus({ preventScroll: true }); // The button goes away.
              toEnd();
            }}
          >
            <Icon name="keyboard_arrow_down" />
          </button>
        </div>
      )}
    </MergeAbove>
  );
}

const keysOf = (views: TurnView[]) =>
  views.flatMap(({ turn, items }) => [`${turn.id}-work`, `${turn.id}-end`, ...items.flatMap((item) => (isOpen(item) ? [item.id] : [item.id, `${item.id}-answer`, `${item.id}-auto`, `${item.id}-team`, `${item.id}-done`]))]);

/** What the user decides about it is still to come, and enters then. */
const isOpen = (item: Item) => waitsForUser(item) || isUnhurried(item) || ((item.kind === 'limit' || item.kind === 'pull-request' || item.kind === 'review' || item.kind === 'watch') && item.state === 'open') || (item.kind === 'result' && (item.state === 'open' || item.state === 'partly-accepted'));

/** What a turn that goes on with earlier work says first, when there was talk in between. */
function goesOnWith({ items }: ChatState, { continues }: Turn, before: Turn | undefined): string | null {
  if (!continues || before?.id === continues || before?.continues === continues) return null;
  const words = askedIn(items, continues);
  return words ? `Goes on with “${words.length > 80 ? `${words.slice(0, 80).trimEnd()}…` : words}”.` : 'Goes on with what was stopped.';
}

const TurnBlock = memo(function TurnBlock({ view: { turn, items }, isLast, canContinue, goesOnWith, canRewind, kept, toEnd, pulls }: { /** The pull requests whose cards stand below it, as JSON, so that it is not drawn again for nothing. */ pulls: string; view: TurnView; isLast: boolean; canContinue: boolean; goesOnWith: string | null; canRewind: boolean; kept: string | null; toEnd: () => void }) {
  const all = items.filter((item): item is StepItem => item.kind === 'step');
  const doings = all.filter((step) => isTold(step) && (isLast || step.title !== NOT_SENT));
  const steps = all.filter((step) => !isTold(step));
  const first = canRewind && turn.startedBy !== 'team' && items.find((item) => item.kind === 'text' && item.from === 'user');
  const isWatched = turn.startedBy === 'watch';
  const isOfTeam = turn.startedBy === 'team';
  const told = isOfTeam && items.find((item) => item.kind === 'text' && item.from === 'user');
  const round = items.find((item) => item.kind === 'round');
  const writing = turn.state === 'working' ? items.at(-1)?.id : undefined;
  return (
    <div className="turn">
      {goesOnWith && (
        <Entering as="div" kind="rise" className="msg" id={`${turn.id}-goes-on`}>
          <p className="dim">
            <Icon name="play_arrow" /> {goesOnWith}
          </p>
        </Entering>
      )}
      {isWatched && <CameIn items={items} />}
      {told && told.kind === 'text' && <FromTeam item={told} />}
      {/* What the user wrote while a turn of a team went on stands where the agent got it. */}
      {saidIn(isWatched || isOfTeam ? items.filter((item) => item.kind !== 'text' || item.from !== 'user' || (isOfTeam && item !== told && !item.byTeam)) : items).map((said) =>
        Array.isArray(said) ? (
          <Allowed key={said[0]!.id} items={said} />
        ) : (
          <Said key={said.id} item={said} isStreaming={said.id === writing} unanswered={whyUnanswered(turn)} canRewind={said === first} isKept={kept === null ? null : kept.includes(said.id)} />
        ),
      )}
      <Entering as="div" kind="rise" className="msg" id={`${turn.id}-work`}>
        <Work turn={turn} steps={steps} others={otherModels(turn, items)} isWaiting={items.some(waitsForUser)} />
      </Entering>
      {round && <Round item={round} result={items.find((item) => item.kind === 'result')} />}
      {items.map((item) => isAfter(item) && !(round && item.kind === 'result') && <Said key={item.id} item={item} isStreaming={false} unanswered="" canRewind={false} isKept={null} />)}
      {(JSON.parse(pulls) as ChatPull['source'][]).map((source) => (
        <LivePull key={source.url} source={source} chatId={turn.chatId} />
      ))}
      {doings.map((step) => (
        <Told key={step.id} step={step} />
      ))}
      {(canContinue || turn.state === 'failed' || (turn.state === 'stopped' && turn.stoppedBy !== 'limit') || unseenIn(turn)) && <Ending turn={turn} isLast={isLast} canContinue={canContinue} isWatched={isWatched} toEnd={toEnd} />}
      {turn.state === 'done' && turn.isUnseen && <Unseen steps={steps} />}
    </div>
  );
});

const Said = memo(function Said({ item, isStreaming, unanswered, canRewind, isKept }: { item: Exclude<Item, StepItem>; isStreaming: boolean; unanswered: string; canRewind: boolean; /** Null where nothing can be kept in view. */ isKept: boolean | null }) {
  switch (item.kind) {
    case 'text':
      return (
        <Entering as="div" kind="rise" className={item.from === 'user' ? 'msg user' : 'msg'} id={item.id}>
          {canRewind && (
            <button type="button" className="icon" aria-label="Rewind to before this message" data-tip="Rewind chat and code to here" onClick={() => void rewind(item.chatId, item.turnId)}>
              <Icon name="history" />
            </button>
          )}
          {item.from === 'user' ? <UserText item={item} /> : <Markdown text={item.text} isStreaming={isStreaming} />}
          {item.from === 'agent' && !isStreaming && isKept !== null && <KeepInView item={item} isKept={isKept} />}
        </Entering>
      );
    case 'approval':
      return <Approval item={item} unanswered={unanswered} />;
    case 'plan':
      return <Plan item={item} unanswered={unanswered} />;
    case 'question':
      return <Question item={item} unanswered={unanswered} />;
    case 'repository':
      return <AskedRepository item={item} unanswered={unanswered} />;
    case 'team':
      return <TeamProposal item={item} unanswered={unanswered} />;
    case 'look':
      return <Look item={item} />;
    case 'limit':
      return <Limit item={item} />;
    case 'result':
      return <Result item={item} />;
    case 'pull-request':
      return <PullRequestCard item={item} />;
    case 'review':
      return <ReviewCard item={item} />;
    case 'watch':
      return <WatchCard item={item} />;
    case 'round':
      return null; // Stands once below its turn.
  }
});

/** Files, and what went along from GitHub or from a page, stand apart from the words of the user. */
const UserText = ({ item }: { item: TextItem }) => {
  const { text, pointed, files, repliesTo } = item;
  const about = sourcesOf(item);
  return about.length || pointed || files?.length || repliesTo ? (
    <div className="bubbles">
      {repliesTo && <RepliesTo to={repliesTo} />}
      {files && <SentFiles files={files} />}
      {text && <div className="bubble">{text}</div>}
      {about.length > 0 && <SentLinks all={about} />}
      {pointed && <PointedNote pointed={pointed} />}
    </div>
  ) : (
    <div className="bubble">{text}</div>
  );
};

export const ENGINE_STOPPED = 'Puffin’s engine stopped while the agent was working.';

/** Why Puffin does not know what a stopped turn changed, for as long as it does not. */
const unseenIn = ({ state, isUnseen, problem }: Turn): Problem | null => (state === 'stopped' && isUnseen ? problem : null);

/** Why Puffin could not look has its own place, for as long as that is so. Removing the chat asks about commits that it keeps, and the plan of a team says that nobody in it gets Auto. */
const HAS_OWN_PLACE = /^(Look at what|Keep commits on|Work in) /;
/** It goes along with the next turn, and then this is not true any more. */
const NOT_SENT = 'Your last message is not sent yet';
/** What Puffin itself did or left out, such as putting files of the user away: that must not stay folded. */
const isTold = ({ about, title }: StepItem) => about !== undefined && !HAS_OWN_PLACE.test(title);

/** Where the chat goes on after the user chose another branch. */
const GOES_ON = /^Your next message /;

const Told = ({ step }: { step: StepItem }) => (
  <Entering as="div" kind="rise" className="msg told" id={step.id}>
    <Icon name={step.action === 'command' ? 'play_arrow' : GOES_ON.test(step.title) ? 'call_split' : 'settings'} />
    <p>
      <b>{step.title}.</b> {step.about}
      {step.detail && (
        <code>
          <Exact text={step.detail} />
        </code>
      )}
    </p>
  </Entering>
);

/** Without a card there is no other place that says it, and a step alone would stay folded. */
function Unseen({ steps }: { steps: StepItem[] }) {
  const said = steps.findLast(({ about }) => about);
  return said?.about ? <Notice problem={{ code: 'outdated', message: said.about, fix: null }} /> : null;
}

/** How a turn ended that did not finish, with the way to go on. */
function Ending({ turn, isLast, canContinue, isWatched, toEnd }: { turn: Turn; isLast: boolean; canContinue: boolean; isWatched: boolean; toEnd: () => void }) {
  const wrong = turn.state === 'failed' ? turn.problem : unseenIn(turn);
  const isLeft = turn.continueDismissed === true;
  const isOnItsWay = useStore(goingOn, (all) => all.includes(turn.chatId)) || undefined;
  const problem = wrong && (isWatched || isLeft) ? { ...wrong, fix: null } : wrong; // There the card says how to go on, or the user does not want to.
  const goesOn = useEngine((state) => state.chats.get(turn.chatId)?.chat.goesOn);
  const agentId = useEngine((state) => state.chats.get(turn.chatId)?.chat.agentId);
  const isAtLimit = problem?.code === 'agent-at-limit' && agentId !== undefined;
  return (
    <Entering as="div" kind="rise" className="msg" id={`${turn.id}-end`}>
      {turn.state === 'stopped' && turn.stoppedBy !== 'limit' && (
        <p className="dim">
          <Icon name="pause_circle" /> {turn.stoppedBy === 'engine' ? ENGINE_STOPPED : 'You stopped this.'}
        </p>
      )}
      {problem && <Notice problem={isAtLimit ? withoutFix(problem) : problem} />}
      {turn.state === 'failed' && turn.isUnseen === false && (
        <p className="dim">
          <Icon name="check" /> Puffin has looked since then. The result has all of the work.
        </p>
      )}
      {isLast && isAtLimit && (goesOn?.turnId === turn.id ? <GoesOn chatId={turn.chatId} goesOn={goesOn} /> : <WaysOn chats={[{ chatId: turn.chatId, turnId: turn.id }]} agentId={agentId} until={problem.until} canTry />)}
      {canContinue && (
        <div className="row" data-reach={`${turn.id}-end`}>
          <button type="button" className="tonal" aria-disabled={isOnItsWay} onClick={() => void goOn(turn.chatId, toEnd)}>
            Continue
          </button>
        </div>
      )}
    </Entering>
  );
}

/** Until the next message, a rewind can be undone. */
function Rewound({ chatId, at }: { chatId: string; at: number }) {
  // Then the message box says that the files are not back yet.
  const isChatOnly = useStore(problems, (all) => all[chatId]?.code === 'outdated');
  return (
    <Entering as="div" kind="rise" className="msg" id={`rewound-${at}`}>
      <p className="dim">
        <Icon name="history" /> {isChatOnly ? 'The chat is' : 'Chat and code are'} back to before that message, and its text is in the reply box. What you accepted stays accepted, and so does what commands did outside the project.
      </p>
      <button type="button" className="tonal" onClick={() => void undoRewind(chatId)}>
        Undo the rewind
      </button>
    </Entering>
  );
}
