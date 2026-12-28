import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ProblemError, workerOf, type ChatState, type Item, type NeedsYouItem, type ResultItem, type Waiting } from '../../protocol/index.ts';
import { openChanges } from '../changes/open.ts';
import { isEmptyDraft, openChat, problems, sendDraft } from '../chat/actions.ts';
import { Approval, AskedRepository, Limit, Plan, Question } from '../chat/Ask.tsx';
import { useAnswering } from '../chat/answering.ts';
import { PointsAt } from '../chat/Composer.tsx';
import { ENGINE_STOPPED } from '../chat/Conversation.tsx';
import { drafts, setDraft } from '../chat/drafts.ts';
import { Entering } from '../chat/Entering.tsx';
import { Markdown } from '../chat/markdown/Markdown.tsx';
import { Notice } from '../chat/Notice.tsx';
import { DraftFiles } from '../chat/Files.tsx';
import { coming, files } from '../chat/files.ts';
import { WaysOn } from '../chat/AtLimit.tsx';
import { Files, Tests } from '../chat/Result.tsx';
import { whyUnanswered } from '../chat/turns.ts';
import { loadChat, request, useEngine } from '../client.ts';
import { Exact } from '../chat/Exact.tsx';
import { Icon } from '../components/Icon.tsx';
import { Words } from '../components/Words.tsx';
import { isFront } from '../lib/front.ts';
import { useStore } from '../lib/store.ts';
import { inWords, withoutFix } from '../lib/problems.ts';
import { listed } from '../lib/text.ts';
import { BeforeOf } from '../plugins/git/BeforeCard.tsx';
import { PullRequestCard, ReviewCard } from '../plugins/git/Cards.tsx';
import { canRead } from '../plugins/git/github.ts';
import { MergeOf } from '../plugins/git/MergeCard.tsx';
import { WatchCard } from '../plugins/git/WatchCards.tsx';
import { pluginsOn } from '../plugins/registry.ts';
import { openTerminalFor } from '../plugins/terminal/terminals.ts';
import { openPreview, studioOf } from '../studio/studio.ts';
import { iconOf, nameOf } from './words.ts';
import { openPlace, placeButton } from './open.ts';
import { chosen, choose, haveRead } from './inbox.ts';

/** The thing itself: the same card as in the chat where all that is needed to judge it fits here, and else what it is, in short. */
export function Card({ one, isInView, tabId }: { one: Waiting; isInView: boolean; tabId: string }) {
  const chat = useEngine((state) => state.chats.get(one.chatId ?? ''));
  const isLoaded = useLoaded(chat);
  if (one.wait?.group === 'to-merge' && one.wait.source && canRead()) return <MergeOf url={one.wait.source.url} otherwise={<PluginCard one={one} />} />;
  if (one.wait?.group === 'before' && one.wait.source && canRead()) return <BeforeOf url={one.wait.source.url} otherwise={<PluginCard one={one} />} />;
  if (one.wait) return <PluginCard one={one} />;
  if (!chat || !isLoaded) return null; // In a moment. A chat that is gone has nothing to answer.
  const item = one.item && (itemIn(chat, one.item.id) as NeedsYouItem | undefined);
  return (
    <>
      {one.kind !== 'answer' && one.kind !== 'review' && <LastWords chat={chat} before={item} />}
      {item ? <ItemCard item={item} chat={chat} one={one} /> : one.kind === 'answer' ? <Answer one={one} chat={chat} isInView={isInView} tabId={tabId} /> : one.limit ? <AtLimit all={[one]} /> : one.kind === 'stuck' ? <Stuck one={one} chat={chat} /> : <Failed one={one} chat={chat} />}
    </>
  );
}

const itemIn = (chat: ChatState, id: string) => [chat, ...(chat.team?.workers ?? [])].flatMap(({ items }) => items).find((item) => item.id === id);

/** Without a connection it goes on with what there is. */
function useLoaded(chat: ChatState | undefined): boolean {
  const [failed, setFailed] = useState<string | null>(null);
  const id = chat?.chat.id;
  const isLoaded = chat?.loaded ?? false;
  useEffect(() => {
    if (id && !isLoaded) loadChat(id).catch(() => setFailed(id));
  }, [id, isLoaded]);
  return isLoaded || failed === id;
}

/** What the agent said last, before it asked this. */
function LastWords({ chat: { items }, before }: { chat: ChatState; before: Item | undefined }) {
  const said = items.findLast((item) => item.kind === 'text' && item.from === 'agent' && item.text.trim() && (!before || before.chatId !== item.chatId || item.number < before.number));
  if (said?.kind !== 'text') return null;
  const words = before?.kind === 'question' && before.meanwhile !== undefined ? 'Before it asked, the agent said' : 'The agent said last'; // It went on after that.
  return (
    <div className="lastwords">
      <small className="dim">{words}</small>
      <div tabIndex={0} role="group" aria-label={words}>
        <Markdown text={said.text} isStreaming={false} />
      </div>
    </div>
  );
}

function ItemCard({ item, chat, one }: { item: NeedsYouItem; chat: ChatState; one: Waiting }) {
  const turn = [chat, ...(chat.team?.workers ?? [])].flatMap(({ turns }) => turns).find(({ id }) => id === item.turnId);
  const unanswered = turn ? whyUnanswered(turn) : 'Not answered';
  switch (item.kind) {
    case 'question':
      return <Question item={item} unanswered={unanswered} />;
    case 'approval': {
      const worker = workerOf(chat, item);
      return <Approval item={item} unanswered={unanswered} {...(worker && { from: { chatId: chat.chat.id, name: worker.title } })} />;
    }
    case 'plan':
      return <Plan item={item} unanswered={unanswered} />;
    case 'limit':
      return <Limit item={item} />;
    case 'watch':
      return <WatchCard item={item} />;
    case 'result':
      return item.state === 'open' || item.state === 'partly-accepted' ? <ResultCard item={item} one={one} /> : null;
    case 'pull-request':
      return <PullRequestCard item={item} />;
    case 'review':
      return <ReviewCard item={item} />;
    case 'repository':
      if (item.state !== 'open') return <AskedRepository item={item} unanswered={unanswered} />;
      return (
        <Short one={one} id={item.id}>
          <p>
            It wants to {item.access === 'read' ? 'read' : 'work in'} another repository. The agent says: “<Exact text={item.note} />”
          </p>
        </Short>
      );
    case 'team':
      if (item.state !== 'open') return null;
      return (
        <Short one={one} id={item.id}>
          <p>
            {item.workers.length === 1 ? 'One agent' : `${item.workers.length} agents`}: <Exact text={listed(item.workers.map(({ name }) => name))} />. You choose their models and what they may do in the chat.
          </p>
        </Short>
      );
  }
}

/** What needs more than fits here: what it is, and the way to its place. */
function Short({ one, id, children }: { one: Waiting; id: string; children: ReactNode }) {
  return (
    <Entering as="section" kind="grow" className="card ask" id={id} label={nameOf(one)}>
      <h3>
        <Icon name={iconOf(one)} />
        {nameOf(one)}
      </h3>
      {children}
      <div className="row">
        <button type="button" className="filled" data-opens onClick={() => openPlace(one)}>
          {placeButton(one)}
        </button>
      </div>
    </Entering>
  );
}

/** Its files and tests. A yes to code belongs beside the code. */
function ResultCard({ item, one }: { item: ResultItem; one: Waiting }) {
  const isPlugin = useEngine((state) => studioOf(item.chatId, state) !== undefined);
  const repositories = useEngine((state) => state.repositories);
  const open = (repositoryId?: string, path?: string) => {
    openChat(item.chatId);
    if (isPlugin && !path) openPreview(item.chatId);
    else openChanges(item, repositoryId, path);
  };
  const icon = iconOf(one);
  return (
    <>
      <Entering as="section" kind="grow" className="card result" id={item.id} label="Result">
        <h3>
          <Icon name={icon} filled className={icon === 'error' ? 'bad' : 'good'} />
          {nameOf(one)}
        </h3>
        {item.problem && (
          <p>
            <Words text={[item.problem.message, item.problem.fix].filter(Boolean).join(' ')} />
          </p>
        )}
        {item.repositories.map(({ repositoryId, files, tests }) => (
          <div key={repositoryId} className="repository">
            {item.repositories.length > 1 && <h4>{repositories.find(({ id }) => id === repositoryId)?.name}</h4>}
            <Files files={files} onOpen={(path) => open(repositoryId, path)} />
            {tests && <Tests tests={tests} />}
          </div>
        ))}
        <div className="row end">
          <button type="button" className="filled" data-opens onClick={() => open()}>
            {isPlugin ? 'Look at the plugin' : 'Look at the changes'}
          </button>
        </div>
      </Entering>
      <p className="dim">{isPlugin ? 'You install it beside its preview, not here.' : 'You accept it beside its changes, not here.'}</p>
    </>
  );
}

/** Long enough to have seen that it is there. */
const SEEN_AFTER = 1000;

/** An agent that said something and asked nothing. It goes once the user has seen it and went on. What they typed is the draft of the chat, and while there is one it stays. */
function Answer({ one, chat, isInView, tabId }: { one: Waiting; chat: ChatState; isInView: boolean; tabId: string }) {
  const { give } = useAnswering();
  const front = useStore(isFront);
  const chatId = chat.chat.id;
  const text = useStore(drafts, (all) => all[chatId] ?? '');
  const isAdding = useStore(coming, (all) => all.some(({ key }) => key === chatId));
  const hasFiles = useStore(files, (all) => Boolean(all[chatId])) || isAdding;
  const said = useMemo(() => chat.items.filter((item) => item.turnId === one.version && item.kind === 'text' && item.from === 'agent').at(-1), [chat.items, one.version]);
  const since = useRef(0);
  useEffect(() => {
    if (!isInView || !front) return;
    since.current ||= Date.now();
  }, [isInView, front]);
  useEffect(() => {
    if (!isInView) return;
    return () => {
      if (!since.current || Date.now() - since.current < SEEN_AFTER || !isEmptyDraft(chatId)) return;
      if (chosen.get()?.one?.id === one.id) choose(null);
      haveRead(chatId, { id: one.id, version: one.version });
    };
  }, [isInView, chatId, one.id, one.version]);

  const canSend = Boolean(text.trim()) || hasFiles;
  const send = (event: FormEvent) => {
    event.preventDefault();
    if (!canSend) return;
    void give(
      chatId,
      async () => {
        if (!(await sendDraft(chatId))) throw problemOf(chatId);
      },
      'Sent',
    );
  };
  return (
    <>
      {said?.kind === 'text' ? <Markdown text={said.text} isStreaming={false} /> : <p className="dim">It is done, and said nothing.</p>}
      <PointsAt tabId={tabId} draftKey={chatId} />
      <DraftFiles tabId={tabId} draftKey={chatId} />
      <form className="reply" onSubmit={send}>
        <input className="input" data-letter="R" aria-keyshortcuts="R" aria-label="Reply" placeholder="Reply" value={text} onChange={(event) => setDraft(chatId, event.target.value)} />
        <button className="filled" disabled={!canSend}>
          Send
        </button>
      </form>
      <p className="dim">{canSend ? 'It stays here until you send this or take it out.' : 'It goes away once you have seen it.'}</p>
    </>
  );
}

/** What the chat says at its message box, for here. */
function problemOf(chatId: string): Error {
  const problem = problems.get()[chatId];
  return problem ? new ProblemError(problem.code, problem.message, problem.fix) : new Error('not sent');
}

/** Chats that stand still because their agent takes no more now. */
export function AtLimit({ all }: { all: Waiting[] }) {
  const { give } = useAnswering();
  const [first] = all;
  const { agentId, until, isOver } = first!.limit!;
  const problem = useEngine((state) => state.chats.get(first!.chatId!)?.turns.at(-1)?.problem);
  const chats = all.map(({ chatId, version }) => ({ chatId: chatId!, turnId: version }));
  const name = all.length > 1 ? `${all.length} chats wait` : nameOf(first!); // Which agent it is stands above it.
  return (
    <Entering as="section" kind="grow" className="card ask" id={first!.version} label={name}>
      <h3>
        <Icon name={iconOf(first!)} />
        {name}
      </h3>
      {isOver && <p>The limit is over. Nothing goes on before you say so.</p>}
      {problem && !isOver && (
        <p>
          <Words text={inWords(withoutFix(problem))} />
        </p>
      )}
      <WaysOn chats={chats} agentId={agentId} until={until} />
      {until === undefined && all.length === 1 && (
        <div className="row">
          <button type="button" className="text" onClick={() => void give(chats[0]!.chatId, () => request('seeChat', chats[0]!), 'Left')}>
            Leave it
          </button>
        </div>
      )}
    </Entering>
  );
}

/** A turn that did not come to its end: the agent could not, or Puffin itself was gone. */
function Failed({ one, chat }: { one: Waiting; chat: ChatState }) {
  const { give } = useAnswering();
  const chatId = chat.chat.id;
  const problem = chat.turns.find(({ id }) => id === one.version)?.problem;
  return (
    <Entering as="section" kind="grow" className="card ask" id={one.version} label={nameOf(one)}>
      <h3>
        <Icon name={iconOf(one)} />
        {nameOf(one)}
      </h3>
      {one.kind === 'cut' && <p>{ENGINE_STOPPED} What it did until then is still there.</p>}
      {problem && (
        <p>
          <Words text={inWords(problem)} />
        </p>
      )}
      <div className="row">
        <button type="button" className="filled" onClick={() => void give(chatId, () => request('continueChat', { chatId }), 'It goes on')}>
          Continue
        </button>
        <button type="button" className="text" onClick={() => void give(chatId, () => request('seeChat', { chatId, turnId: one.version }), 'Left')}>
          Leave it
        </button>
      </div>
    </Entering>
  );
}

function Stuck({ one, chat }: { one: Waiting; chat: ChatState }) {
  const problem = chat.chat.team?.problem;
  return (
    <Short one={one} id={`${one.id}-${one.version}`}>
      {problem && <Notice problem={problem} />}
    </Short>
  );
}

const IN_TERMINAL = ['agent-not-signed-in', 'agent-not-installed', 'github-unavailable'];

/** Something of a plugin that comes with Puffin, such as a schedule that cannot start, with the way out. */
function PluginCard({ one }: { one: Waiting }) {
  const { give } = useAnswering();
  const { problem, note, pluginId, blocked } = one.wait!;
  const plugins = useEngine((state) => state.plugins);
  const on = pluginsOn({ plugins });
  const own = on.find(({ id }) => id === pluginId)?.half.waitAnswers?.(one.wait!) ?? [];
  const hasTerminal = problem !== null && IN_TERMINAL.includes(problem.code) && on.some(({ id }) => id === 'terminal');
  const place = placeButton(one);
  return (
    <Entering as="section" kind="grow" className="card ask" id={`${one.id} ${one.version}`} label={nameOf(one)}>
      <h3>
        <Icon name={problem ? 'error' : iconOf(one)} />
        <span>
          <Words text={problem?.message ?? one.wait!.title} />
        </span>
      </h3>
      {(note || problem?.fix || blocked) && (
        <p>
          <Words text={[problem?.fix, blocked, note].filter(Boolean).join(' ')} />
        </p>
      )}
      <div className="row">
        {hasTerminal ? (
          <button type="button" className="filled" data-opens onClick={() => openTerminalFor(one.projectId)}>
            Open a terminal
          </button>
        ) : (
          place && (
            <button type="button" className="filled" data-opens onClick={() => openPlace(one)}>
              {place}
            </button>
          )
        )}
        {own.map(({ text, says, run }) => (
          <button key={text} type="button" className="text" onClick={() => void give('', run, says)}>
            {text}
          </button>
        ))}
      </div>
    </Entering>
  );
}
