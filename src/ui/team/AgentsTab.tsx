import { useEffect, useLayoutEffect, useState } from 'react';
import { toProblem, type AgentMessage, type Chat } from '../../protocol/index.ts';
import { attempt } from '../chat/actions.ts';
import { withWhat } from '../chat/Composer.tsx';
import { Entering } from '../chat/Entering.tsx';
import { Markdown } from '../chat/markdown/Markdown.tsx';
import { Notice } from '../chat/Notice.tsx';
import { useStickyScroll } from '../chat/useStickyScroll.ts';
import { describeUse } from '../chat/Work.tsx';
import { request, useEngine } from '../client.ts';
import { Icon } from '../components/Icon.tsx';
import { AgentMark } from '../components/Mark.tsx';
import { markSeen } from '../lib/motion.ts';
import { useProblem } from '../lib/problems.ts';
import { listed, plural, shortName, withNames } from '../lib/text.ts';
import type { Tab } from '../panes/workspace.ts';
import { useMade } from './follow.ts';
import { Instructions } from './Instructions.tsx';
import { inText, LEAD, membersOf, ownUse, PUFFIN, widerModeOf, workersOf, type Member } from './members.ts';
import { ASKS } from './plan.ts';

/** Brings what the agents of a team wrote, also again after a lost connection. */
export function useMessages(chatId: string) {
  const messages = useEngine((state) => state.chats.get(chatId)?.team?.messages ?? null);
  const isMissing = useEngine((state) => state.connection === 'online' && state.chats.get(chatId)?.team?.messages === null);
  const [problem, setProblem] = useProblem();
  useEffect(() => {
    if (!isMissing) return;
    request('loadMessages', { chatId }).then(
      () => setProblem(null),
      (error: unknown) => setProblem(toProblem(error)),
    );
  }, [chatId, isMissing, setProblem]);
  return { messages, problem };
}

export const useMembers = (chatId: string) =>
  useMade((state) => {
    const lead = state.chats.get(chatId);
    return lead ? membersOf(lead) : [];
  });

/** All that the agents of a team write to each other. The user reads along, and writes to the lead in the chat. */
export function AgentsTab({ tab }: { tab: Tab }) {
  const chatId = tab.about!;
  const { messages, problem } = useMessages(chatId);
  const members = useMembers(chatId);
  const [who, setWho] = useState<string | null>(null);
  const one = members.find(({ chat }) => chat.id === who && chat.lead);
  const isAtWork = useEngine((state) => state.chats.get(chatId)?.chat.team?.state === 'working');
  const { scroller, content } = useStickyScroll(isAtWork);
  const shown = messages?.filter(({ from, to }) => who === null || from === who || to.includes(who)) ?? [];
  return (
    <div className="scroll talk" ref={scroller} tabIndex={0} data-first role="region" aria-label="What the agents say">
      <div className="col" ref={content}>
        <p className="dim">You can read along. To say something, write to your agent in the chat.</p>
        <div className="row" role="group" aria-label="Show">
          {[{ id: null, name: 'Everyone' }, ...members.map(({ chat, name }) => ({ id: chat.id, name }))].map(({ id, name }) => (
            <button key={name} type="button" className="chip" aria-pressed={who === id} onClick={() => setWho(id)}>
              {name}
            </button>
          ))}
        </div>
        {one && <About key={one.chat.id} member={one} />}
        <Use chatId={chatId} members={members} />
        {problem && <Notice problem={problem} />}
        {messages && <Messages messages={shown} members={members} />}
        {messages && !shown.length && <p className="dim">Nothing yet.</p>}
      </div>
    </div>
  );
}

/** The one that the user chose to read: what it is good at, what it runs on, and the words that it began with. */
function About({ member: { chat, name } }: { member: Member }) {
  const agents = useEngine((state) => state.agents);
  const wider = useEngine((state) => (state.chats.get(chat.lead!.chatId)?.chat.team?.state !== 'done' ? widerModeOf(state.agents, chat) : undefined));
  const line = useEngine((state) => state.specialists.find(({ id }) => id === chat.lead?.specialistId)?.line);
  const used = useMade((state) => state.chats.get(chat.lead!.chatId)?.team?.workers.flatMap((one) => (one.chat.id === chat.id ? (ownUse(one) ?? []) : []))[0] ?? null);
  return (
    <section className="when" aria-label={`About ${name}`}>
      <p>
        <b>{name}</b>
        {line && ` · ${line}`}
      </p>
      <p className="dim">
        {withWhat(agents, chat)}
        {wider && ` · ${ASKS[wider].name}`}
        {used && ` · ${describeUse(used)}`}
      </p>
      {chat.lead!.specialistId && <Instructions chatId={chat.id} />}
    </section>
  );
}

/** Those that are here at first do not enter. */
export function Messages({ messages, members }: { messages: AgentMessage[]; members: Member[] }) {
  const [first] = useState(() => messages.map(({ id }) => `said-${id}`));
  useLayoutEffect(() => markSeen(first), [first]);
  return messages.map((message) => <Said key={message.id} message={message} members={members} isOld={first.includes(`said-${message.id}`)} />);
}

function Said({ message: { id, from, to, kind, isAnswer, text, taskId, createdAt, chatId }, members, isOld }: { message: AgentMessage; members: Member[]; isOld: boolean }) {
  const title = useEngine((state) => state.chats.get(chatId)?.team?.tasks.find((one) => one.id === taskId)?.title);
  const nameOf = (one: string) => members.find(({ chat }) => chat.id === one)?.name ?? 'an earlier worker';
  const writer = from === null ? null : members.find(({ chat }) => chat.id === from);
  const isToAll = to.length > 1 && members.every(({ chat }) => chat.id === from || to.includes(chat.id));
  const about = title ? ` “${title}”` : ' a task';
  const what = { message: isAnswer ? 'answers' : 'to', question: 'asks', 'handed-in': `handed in${about}, to`, finding: `found something in${about}, to` }[kind];
  const body = (
    <>
      <AgentMark {...(from === null ? PUFFIN : (writer?.look ?? LEAD))} />
      <div>
        <p className="from">
          <b>{from === null ? 'Puffin' : nameOf(from)}</b> {what} {isToAll ? 'everyone' : listed(to.map((one) => inText(nameOf(one))))} <time>{new Date(createdAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}</time>
        </p>
        <Markdown text={withNames(text)} isStreaming={false} />
      </div>
    </>
  );
  return isOld ? (
    <div className="say">{body}</div>
  ) : (
    <Entering as="div" kind="rise" className="say" id={`said-${id}`}>
      {body}
    </Entering>
  );
}

/** More talk than work shows here first. */
function idleIn({ lead }: Chat) {
  const { all, idle } = lead?.turns ?? { all: 0, idle: 0 };
  return idle > 0 && <span className="idle">{`${idle} of ${plural(all, 'turn')} changed nothing`}</span>;
}

/** What each used, and the place to stop one of them. */
function Use({ chatId, members }: { chatId: string; members: Member[] }) {
  const [isOpen, setOpen] = useState(false);
  const agents = useEngine((state) => state.agents);
  const isTeamAtWork = useEngine((state) => state.chats.get(chatId)?.chat.team?.state === 'working');
  const uses = useMade((state) => {
    const lead = state.chats.get(chatId);
    return lead ? [lead, ...workersOf(lead)].map((one) => [one.chat.id, ownUse(one)] as const) : [];
  });
  return (
    <div className="use">
      <button type="button" className="fold" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>
        <Icon name="chevron_right" />
        <span>What each agent used</span>
      </button>
      {isOpen && (
        <ul className="tasks fold-body">
          {members.map(({ chat, name, look, isWorking, isBusy, isStopped }) => {
            const agent = agents.find(({ id }) => id === chat.agentId);
            const model = agent?.models.find(({ id }) => id === chat.modelId);
            const used = uses.find(([id]) => id === chat.id)?.[1];
            return (
              <li key={chat.id}>
                <AgentMark {...look} isWorking={isBusy} />
                <span>
                  <b>{name}</b>
                  <small>
                    {[agent?.name, model && shortName(model.name)].filter(Boolean).join(', ')}
                    {' · '}
                    {used ? describeUse(used) : 'Nothing yet'}
                    {idleIn(chat)}
                  </small>
                </span>
                {chat.id !== chatId && isTeamAtWork && <StopOne chatId={chatId} workerId={chat.id} name={name} isWorking={isWorking} isStopped={isStopped} />}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** Stops one worker and nobody else, or lets it go on. The lead hears it. */
export function StopOne({ chatId, workerId, name, isWorking, isStopped }: { chatId: string; workerId: string; name: string; isWorking: boolean; isStopped: boolean }) {
  if (!isWorking && !isStopped) return null;
  return (
    <button type="button" className="tonal" onClick={() => void attempt(chatId, () => request(isWorking ? 'stopTurn' : 'continueChat', { chatId: workerId }))}>
      {isWorking ? `Stop ${name}` : `Let ${name} go on`}
    </button>
  );
}
