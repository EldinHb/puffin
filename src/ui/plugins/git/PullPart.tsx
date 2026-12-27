import type { AnyPull, Own } from '../../../plugins/git/contract.ts';
import { inWords } from '../../../plugins/git/pull-status.ts';
import type { ChatState } from '../../../protocol/index.ts';
import { AnsweringContext } from '../../chat/answering.ts';
import { openChat } from '../../chat/actions.ts';
import { Chip } from '../../chat/Composer.tsx';
import { Notice } from '../../chat/Notice.tsx';
import { useEngine } from '../../client.ts';
import { Icon } from '../../components/Icon.tsx';
import { focusInside } from '../../lib/focus.ts';
import { openMenu } from '../../shell/state.ts';
import { AgentChips } from './AgentChips.tsx';
import { allPulls, reviewPull, setOwn, takeBefore } from './all-pulls.ts';
import { ReviewCard } from './Cards.tsx';
import { canRead, openSource } from './github.ts';
import { useItem } from './ProposalTabs.tsx';
import { useCall } from './proposals.ts';
import { WatchCard } from './WatchCards.tsx';
import { isOnIn } from './pull-list.ts';

export const OWN: Record<Own, string> = { 'by-itself': 'By itself', prepare: 'Prepare, then ask me', nothing: 'Nothing' };

/** What an agent does with this pull request, and what the user can choose about it. For where agents work on them. */
export function PullPart({ pull }: { pull: AnyPull }) {
  const { source, status, own, chat, workId, isMine } = pull;
  const { isBusy, problem } = useCall(source.url);
  const hasChat = useEngine((state) => chat !== null && state.chats.has(chat.chatId));
  const hasWork = useEngine((state) => workId !== null && workId !== chat?.chatId && state.chats.has(workId));
  const wrong = problem ?? pull.problem;
  const isLeft = own?.does === 'nothing' && status.is !== 'works' && status.is !== 'sends';
  const canLook = status.is === 'asks-review' || status.is === 'changed-often' || status.is === 'reviewed';
  const open = (id: string) => focusInside(openChat(id).id);
  return (
    <section className="promptform pullnow" aria-label="What the agent does here">
      <div className="row">
        <p role="status">{isLeft ? 'No agent looks at this one.' : `${inWords(status)}.`}</p>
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
      {status.is === 'before' && (
        <div className="setting">
          <span>Work on {status.comments + status.checks === 1 ? 'this' : 'these'} too?</span>
          <span className="row">
            <button type="button" className="text" aria-disabled={isBusy || undefined} onClick={() => void takeBefore(source.url, false)}>
              Leave {status.comments + status.checks === 1 ? 'it' : 'them'}
            </button>
            <button type="button" className="tonal" aria-disabled={isBusy || undefined} onClick={() => void takeBefore(source.url, true)}>
              Work on {status.comments + status.checks === 1 ? 'it' : 'them'}
            </button>
          </span>
        </div>
      )}
      {isMine && own && (
        <div className="setting">
          <span>
            On this pull request the agent works
            {own.isChosen && <small className="dim">Chosen for this one apart</small>}
          </span>
          <Chip
            label={`On this pull request the agent works: ${OWN[own.does]}`}
            onOpen={(anchor) =>
              openMenu(anchor, 'On this pull request', [
                ...(Object.keys(OWN) as Own[]).map((one) => ({ text: OWN[one], checked: own.isChosen && one === own.does, run: () => void setOwn(source.url, { own: one }) })),
                { text: 'As in the project', checked: !own.isChosen, run: () => void setOwn(source.url, { own: null }) },
              ])
            }
          >
            {OWN[own.does]}
          </Chip>
        </div>
      )}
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
      {wrong && <Notice problem={wrong} />}
    </section>
  );
}

const HERE = { isInbox: false, give: () => Promise.resolve() };

/** The card that waits in its chat, to answer here too. */
export function PullCard({ chatId, itemId }: { chatId: string; itemId: string }) {
  const { item, problem } = useItem(`${chatId}/${itemId}`);
  if (problem) return <Notice problem={problem} />;
  if (!item || !('state' in item) || item.state !== 'open') return null;
  return <AnsweringContext value={HERE}>{item.kind === 'watch' ? <WatchCard item={item} /> : item.kind === 'review' ? <ReviewCard item={item} /> : null}</AnsweringContext>;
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
