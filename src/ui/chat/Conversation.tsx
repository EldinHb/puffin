import { memo, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react';
import type { ChatState, Item, Problem, StepItem, Turn } from '../../protocol/index.ts';
import { waitsForUser } from '../../protocol/index.ts';
import { request } from '../client.ts';
import { Delta } from '../components/Delta.tsx';
import { Icon } from '../components/Icon.tsx';
import { markSeen } from '../lib/motion.ts';
import { plural } from '../lib/text.ts';
import { attempt } from './actions.ts';
import { Approval, Plan, Question } from './Ask.tsx';
import { Entering } from './Entering.tsx';
import { Markdown } from './markdown/Markdown.tsx';
import { Notice } from './Notice.tsx';
import { isWorking, otherModels, turnsOf, whyUnanswered, type TurnView } from './turns.ts';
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
  const { scroller, content, toEnd, holdPlace, hasNew } = useStickyScroll(isWorking(chat));
  useImperativeHandle(ref, () => ({ toEnd }));
  const views = turnsOf(chat);
  const [hidden, setHidden] = useState(() => {
    // What is here already does not enter; only what comes after this does.
    if (!isAllNew) markSeen(keysOf(views));
    return Math.max(0, views.length - TURNS_AT_ONCE);
  });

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
    <>
      <div className="scroll" ref={scroller} tabIndex={0} role="region" aria-label="Chat">
        <div className="col" ref={content}>
          <div ref={top} />
          {views.slice(hidden).map((view, index, shown) => (
            <TurnBlock key={view.turn.id} view={view} isLast={index === shown.length - 1} />
          ))}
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
    </>
  );
}

const keysOf = (views: TurnView[]) =>
  views.flatMap(({ turn, items }) => [`${turn.id}-work`, `${turn.id}-end`, ...items.flatMap((item) => (waitsForUser(item) ? [item.id] : [item.id, `${item.id}-answer`]))]);

const TurnBlock = memo(function TurnBlock({ view: { turn, items }, isLast }: { view: TurnView; isLast: boolean }) {
  const steps = items.filter((item): item is StepItem => item.kind === 'step');
  const writing = turn.state === 'working' ? items.at(-1)?.id : undefined;
  return (
    <div className="turn">
      {items.map((item) => (item.kind === 'step' || item.kind === 'result' ? null : <Said key={item.id} item={item} isStreaming={item.id === writing} unanswered={whyUnanswered(turn)} />))}
      <Entering as="div" kind="rise" className="msg" id={`${turn.id}-work`}>
        <Work turn={turn} steps={steps} others={otherModels(turn, items)} isWaiting={items.some(waitsForUser)} />
      </Entering>
      {items.map((item) => item.kind === 'result' && <Said key={item.id} item={item} isStreaming={false} unanswered="" />)}
      {(turn.state === 'stopped' || turn.state === 'failed') && <Ending turn={turn} canContinue={isLast} />}
    </div>
  );
});

const Said = memo(function Said({ item, isStreaming, unanswered }: { item: Exclude<Item, StepItem>; isStreaming: boolean; unanswered: string }) {
  switch (item.kind) {
    case 'text':
      return (
        <Entering as="div" kind="rise" className={item.from === 'user' ? 'msg user' : 'msg'} id={item.id}>
          {item.from === 'user' ? <div className="bubble">{item.text}</div> : <Markdown text={item.text} isStreaming={isStreaming} />}
        </Entering>
      );
    case 'approval':
      return <Approval item={item} unanswered={unanswered} />;
    case 'plan':
      return <Plan item={item} unanswered={unanswered} />;
    case 'question':
      return <Question item={item} unanswered={unanswered} />;
    case 'result': {
      const files = item.repositories.flatMap((one) => one.files);
      return (
        <Entering as="section" kind="grow" className="card" id={item.id} label="Changed files">
          <h3>
            <Icon name="check_circle" filled className="good" />
            {plural(files.length, 'changed file')}
          </h3>
          <ul className="files">
            {files.map((file) => (
              <li key={file.path}>
                <span className="path" data-tip={file.path}>
                  {file.path}
                </span>
                <Delta added={file.added} removed={file.removed} />
              </li>
            ))}
          </ul>
        </Entering>
      );
    }
  }
});

const ENGINE_STOPPED = 'Puffin’s engine stopped while the agent was working.';

/** How a turn ended that did not finish, with the way to go on. */
function Ending({ turn, canContinue }: { turn: Turn; canContinue: boolean }) {
  const problem: Problem | null = turn.state === 'failed' ? turn.problem : null;
  const goOn = () => attempt(turn.chatId, () => request('continueChat', { chatId: turn.chatId }));
  return (
    <Entering as="div" kind="rise" className="msg" id={`${turn.id}-end`}>
      {problem ? (
        <Notice problem={problem} />
      ) : (
        <p className="dim">
          <Icon name="pause_circle" /> {turn.stoppedBy === 'engine' ? ENGINE_STOPPED : 'You stopped this.'}
        </p>
      )}
      {canContinue && (
        <button type="button" className="tonal" onClick={() => void goOn()}>
          Continue
        </button>
      )}
    </Entering>
  );
}
