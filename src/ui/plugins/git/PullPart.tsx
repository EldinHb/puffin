import { useRef, useState } from 'react';
import { YES, type AnyPull, type Own, type PullPlace, type PullStatus, type Stop } from '../../../plugins/git/contract.ts';
import type { ChatState, RoundItem } from '../../../protocol/index.ts';
import { AnsweringContext } from '../../chat/answering.ts';
import { openChat } from '../../chat/actions.ts';
import { Chip } from '../../chat/Composer.tsx';
import { Notice } from '../../chat/Notice.tsx';
import { useEngine } from '../../client.ts';
import { Icon } from '../../components/Icon.tsx';
import { Theirs } from '../../components/Theirs.tsx';
import { Words } from '../../components/Words.tsx';
import { drawNow, focusInside } from '../../lib/focus.ts';
import { plural } from '../../lib/text.ts';
import { openMenu } from '../../shell/state.ts';
import { AgentChips } from './AgentChips.tsx';
import { allPulls, FOR_ALL, pause, reviewPull, setOwn, takeBefore } from './all-pulls.ts';
import { ReviewCard } from './Cards.tsx';
import { canRead, openSource } from './github.ts';
import { useItem } from './ProposalTabs.tsx';
import { useCall } from './proposals.ts';
import { WatchCard } from './WatchCards.tsx';
import { isOnIn, saysOf } from './pull-list.ts';
import { openRules } from './rules.ts';
import { SayYes } from './SayYes.tsx';

export const OWN: Record<Own, string> = { 'by-itself': 'By itself', prepare: 'Prepare, then ask me', nothing: 'Nothing' };

/** What an agent does with this pull request, and what the user can choose about it. For where agents work on them. */
export function PullPart({ pull, isPaused, place: { login, settings } }: { pull: AnyPull; isPaused: boolean; place: PullPlace }) {
  const { source, status, own, chat, workId, isMine } = pull;
  const { isBusy, problem } = useCall(source.url);
  const hasChat = useEngine((state) => chat !== null && state.chats.has(chat.chatId));
  const hasWork = useEngine((state) => workId !== null && workId !== chat?.chatId && state.chats.has(workId));
  const wrong = problem ?? pull.problem;
  const [asks, setAsks] = useState(false);
  const part = useRef<HTMLElement>(null);
  const choose = (does: Own | null) => {
    if (does === 'by-itself' && own?.does !== 'by-itself') return setAsks(true);
    setAsks(false);
    void setOwn(source.url, { own: does });
  };
  /** Back to the button that asked it. */
  const close = () => {
    setAsks(false);
    drawNow();
    part.current?.querySelector<HTMLElement>('.owns button')?.focus();
  };
  const isLeft = own?.does === 'nothing' && status.is !== 'works' && status.is !== 'sends';
  const canLook = status.is === 'asks-review' || status.is === 'changed-often' || status.is === 'changed-after' || status.is === 'reviewed';
  // The rules say no to what the agent has comments on. Both at once is never shown.
  const hasComments = status.is === 'reviewed' && status.comments > 0;
  const open = (id: string) => focusInside(openChat(id).id);
  return (
    <section ref={part} className="promptform pullnow" aria-label="What the agent does here">
      <div className="row">
        <p role="status">{isLeft ? 'No agent looks at this one.' : `${saysOf(pull, isPaused)}.`}</p>
        {workId && hasWork && (
          <button type="button" className="text" onClick={() => open(workId)}>
            What the agent did
          </button>
        )}
        {chat && hasChat && (
          <button type="button" className="text" onClick={() => open(chat.chatId)}>
            Open its chat
          </button>
        )}
      </div>
      {pull.blocked && !pull.merge && <p>{pull.blocked}</p>}
      {status.is === 'before' && <Older status={status} url={source.url} isBusy={isBusy} />}
      {isMine && own && (
        <div className="setting owns">
          <span>
            On this pull request the agent works
            {own.isChosen && <small className="dim">Chosen for this one apart</small>}
          </span>
          <Chip
            label={`On this pull request the agent works: ${OWN[own.does]}`}
            onOpen={(anchor) =>
              openMenu(anchor, 'On this pull request', [
                ...(Object.keys(OWN) as Own[]).map((one) => ({ text: OWN[one], checked: own.isChosen && one === own.does, run: () => choose(one) })),
                { text: 'As in the project', checked: !own.isChosen, run: () => choose(null) },
              ])
            }
          >
            {OWN[own.does]}
          </Chip>
        </div>
      )}
      {asks && <SayYes title={YES.one.title} text={YES.one.text.replace('{number}', () => String(source.number)).replace('{login}', () => login ?? 'you')} onNo={close} onYes={() => void setOwn(source.url, { own: 'by-itself' }).then(close)} />}
      {isMine && own && own.does !== 'nothing' && (
        <div className="setting">
          <span>
            Agent
            {own.agent && <small className="dim">From its next round on</small>}
          </span>
          <AgentChips label="Agent for this pull request" without="As in its chat" now={own.agent ?? null} onChange={(agent) => void setOwn(source.url, { agent })} />
        </div>
      )}
      {!isMine && canLook && (
        <div className="setting">
          <span>The agent reads it and runs no code of it. You see first what it would say.</span>
          <button type="button" className="tonal" aria-disabled={isBusy || undefined} onClick={() => void reviewPull(source.url)}>
            {status.is === 'asks-review' ? 'Review it now' : 'Review it again'}
          </button>
        </div>
      )}
      {pull.stops && (pull.stops.length > 0 || !hasComments) && <ByTheRules stops={pull.stops} repositoryId={pull.repositoryId} isOwn={settings.approve === 'by-itself'} isPaused={isPaused} />}
      {wrong && <Notice problem={wrong} />}
    </section>
  );
}

/** What was there before agents were turned on goes to them only after a yes. */
function Older({ status: { comments, checks }, url, isBusy }: { status: Extract<PullStatus, { is: 'before' }>; url: string; isBusy: boolean }) {
  const isOne = comments + checks === 1;
  const what = [comments && plural(comments, 'older comment'), checks && plural(checks, 'failed check')].filter(Boolean).join(' and ');
  const them = isOne ? 'it' : 'them';
  return (
    <div className="setting" role="group" aria-label="Older comments and checks">
      <span>
        Should the agent look at {what}?
        <small className="dim">{isOne ? 'It is' : 'They are'} from before you turned agents on here.</small>
      </span>
      <span className="row">
        <button type="button" className="text" aria-disabled={isBusy || undefined} onClick={() => void takeBefore(url, false)}>
          Leave {them}
        </button>
        <button type="button" className="tonal" aria-disabled={isBusy || undefined} onClick={() => void takeBefore(url, true)}>
          Let the agent look at {them}
        </button>
      </span>
    </div>
  );
}

/** What the rules of the user say of this one. `isOwn`: Puffin approves by itself there. */
function ByTheRules({ stops: [first], repositoryId, isOwn, isPaused }: { stops: Stop[]; repositoryId: string; isOwn: boolean; isPaused: boolean }) {
  const [says, about] = first
    ? [isOwn ? 'Puffin does not approve this by itself' : 'Puffin would not approve this', <Reason key="why" stop={first} />]
    : isOwn
      ? ['By your rules Puffin approves this', isPaused ? 'Pull requests are paused, so it waits.' : 'Right before that it asks GitHub again.']
      : ['By your rules Puffin would have approved this', 'It is only a trial, so it waits for you.'];
  return (
    <div className="setting">
      <span>
        {says}
        <small className="dim">{about}</small>
      </span>
      <button type="button" className="text" onClick={() => focusInside(openRules(repositoryId).id)}>
        {isOwn ? 'Rules' : 'Rules and trial'}
      </button>
    </div>
  );
}

/** Why a rule does not hold. The path or the account has a name that others gave it. */
export const Reason = ({ stop: { why, about } }: { stop: Pick<Stop, 'why' | 'about'> }) => (
  <>
    {why}
    {about && (
      <>
        {' '}
        <Theirs text={about} />
      </>
    )}
  </>
);

const HERE = { isInbox: false, hasKeys: false, give: () => Promise.resolve() };

/** The card that waits in its chat, to answer here too. */
export function PullCard({ chatId, itemId }: { chatId: string; itemId: string }) {
  const { item, problem } = useItem(`${chatId}/${itemId}`);
  if (problem) return <Notice problem={problem} />;
  if (!item || !('state' in item) || item.state !== 'open') return null;
  return <AnsweringContext value={HERE}>{item.kind === 'watch' ? <WatchCard item={item} /> : item.kind === 'review' ? <ReviewCard item={item} saysWhich={false} /> : null}</AnsweringContext>;
}

/** Below a message that waits because Puffin is sending what an agent did on a pull request. */
export function WhyItWaits({ round: { isPaused, problem } }: { round: RoundItem }) {
  const { isBusy, problem: own } = useCall(FOR_ALL);
  const wrong = own ?? problem;
  return (
    <li className="why" role="status">
      <span className="dim">
        Waits until the answers of this round are on GitHub.{isPaused && ' Pull requests are paused.'}
        {wrong && (
          <>
            {' '}
            <Words text={[wrong.message, wrong.fix].filter(Boolean).join(' ')} />
          </>
        )}
      </span>
      {isPaused && canRead() && (
        <button type="button" className="text" aria-disabled={isBusy || undefined} onClick={() => void pause(false)}>
          Go on with all pull requests
        </button>
      )}
    </li>
  );
}

/** Above the reply box of a chat whose pull request an agent works on. The agent of the chat never gets the words of others. */
export function PullLine({ chat: { chat, items } }: { chat: ChatState }) {
  const isAbout = items.some((item) => (item.kind === 'pull-request' && item.drafts.some(({ opened }) => opened)) || item.kind === 'round' || item.kind === 'watch');
  return isAbout && canRead() ? <LineOf chatId={chat.id} /> : null;
}

function LineOf({ chatId }: { chatId: string }) {
  const { value } = allPulls.use({});
  const pull = value?.pulls.find(({ chat, state, own }) => chat?.chatId === chatId && state === 'open' && own && own.does !== 'nothing');
  if (!pull || !isOnIn(value!.places, pull.repositoryId)) return null;
  return (
    <p className="dim from pullline">
      <Icon name="visibility" />
      <span>
        Watches <button type="button" className="link" onClick={() => focusInside(openSource(pull.source).id)}>pull request {pull.source.number}</button>. The agent of this chat knows what was done there, not what others wrote.
      </span>
    </p>
  );
}
