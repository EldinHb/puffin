import { useEffect, useState } from 'react';
import { lookWords, type LookItem } from '../../protocol/index.ts';
import { attempt, openChat } from '../chat/actions.ts';
import { effortName, shortName } from '../chat/Composer.tsx';
import { Entering } from '../chat/Entering.tsx';
import { Markdown } from '../chat/markdown/Markdown.tsx';
import { loadChat, request, useEngine } from '../client.ts';
import { Icon } from '../components/Icon.tsx';
import { AgentMark } from '../components/Mark.tsx';
import { dollars, duration, listed, withNames } from '../lib/text.ts';
import type { Tab } from '../panes/workspace.ts';
import { Instructions } from './Instructions.tsx';
import { lookOf, openLook } from './open.ts';
import { lookOfSpecialist } from './specialists.ts';
import { WorkOf } from './WorkOf.tsx';

/** A specialist looks at one thing for the agent of the chat. One line, that opens to what it says. */
export function Look({ item }: { item: LookItem }) {
  const [isOpen, setOpen] = useState(false);
  const { id, specialistId, name, question, state } = item;
  const { says, status, isError } = lookWords(item);
  const isQuoted = state === 'working' || state === 'waiting';
  return (
    <Entering as="div" kind="rise" className="msg" id={id}>
      <button type="button" className="look" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>
        <AgentMark {...lookOfSpecialist(specialistId, name)} isWorking={state === 'working'} />
        <span>
          <b>{name}</b>
          {isError && <Icon name="error" />}
          {says}
          <small>{isQuoted ? status : `“${question}”`}</small>
        </span>
        <Icon name="chevron_right" />
      </button>
      {isOpen && (
        <div className="lookbody">
          <Answer item={item} />
          <Facts item={item} />
          <div className="row">
            <button type="button" className="text" onClick={() => openLook(item.chatId, id)}>
              Read along
            </button>
            <StopLook item={item} />
          </div>
        </div>
      )}
    </Entering>
  );
}

function Answer({ item: { answer, remarks, changed } }: { item: LookItem }) {
  return (
    <>
      {answer && <Markdown text={withNames(answer)} isStreaming={false} />}
      {remarks.length > 0 && (
        <ol>
          {remarks.map((remark, index) => (
            <li key={index}>
              <Markdown text={withNames(remark)} isStreaming={false} />
            </li>
          ))}
        </ol>
      )}
      {changed.length > 0 && (
        <p className="dim">
          <Icon name="error" /> {listed(changed)} changed while it looked, so what it says about {changed.length === 1 ? 'that file' : 'those files'} may be old.
        </p>
      )}
    </>
  );
}

/** Why it was asked, and who did it with what. */
function Facts({ item: { why, note, agentId, modelId, effortId, startedAt, endedAt, usage } }: { item: LookItem }) {
  const agent = useEngine((state) => state.agents.find(({ id }) => id === agentId));
  const model = agent?.models.find(({ id }) => id === modelId);
  const facts = [
    startedAt !== null && endedAt !== null && `Worked for ${duration(endedAt - startedAt)}`,
    [agent?.name, model && shortName(model.name), agent && effortId && effortName(agent, modelId, effortId)].filter(Boolean).join(', '),
    usage && (usage.dollars === null ? 'the price is not known' : dollars(usage.dollars)),
  ].filter(Boolean);
  return (
    <div className="dim">
      {why && <p>Why the lead asked: {why}</p>}
      <p>{facts.join(' · ')}</p>
      {note && <p>{note}</p>}
    </div>
  );
}

function StopLook({ item: { chatId, workerId, name, state } }: { item: LookItem }) {
  if (state !== 'working') return null;
  return (
    <button type="button" className="text" onClick={() => void attempt(chatId, () => request('stopTurn', { chatId: workerId }))}>
      Stop {name}
    </button>
  );
}

/** One look: all that it says, and every step. */
export function LookTab({ tab: { about } }: { tab: Tab }) {
  const item = useEngine((state) => lookOf(about, state));
  const title = useEngine((state) => state.chats.get(item?.chatId ?? '')?.chat.title);
  // After a restart the chat can be not here yet.
  const chatId = about!.split('/')[0]!;
  const mustLoad = useEngine((state) => state.connection === 'online' && state.chats.get(chatId)?.loaded === false);
  useEffect(() => {
    if (mustLoad) void attempt(chatId, () => loadChat(chatId));
  }, [chatId, mustLoad]);
  if (!item) return null;
  const { specialistId, name, question, state, workerId, workTurnId } = item;
  const { says, status } = lookWords(item);
  const isOver = state !== 'working' && state !== 'waiting';
  return (
    <div className="scroll" tabIndex={0} data-first role="region" aria-label={`What ${name} looks at`}>
      <div className="col taskpage">
        <h2>{question}</h2>
        <div className="row">
          <AgentMark {...lookOfSpecialist(specialistId, name)} isWorking={state === 'working'} />
          <p>
            <b>{name}</b>
            {isOver ? says : ` · ${status}`}
          </p>
          <span className="grow" />
          <button type="button" className="text" data-tip={title} onClick={() => openChat(item.chatId)}>
            Go to the chat
          </button>
          <StopLook item={item} />
        </div>
        <Facts item={item} />
        {state === 'done' && (
          <section className="lookbody">
            <h3>What {name} says</h3>
            <Answer item={item} />
          </section>
        )}
        <Instructions chatId={workerId} />
        {workTurnId && <WorkOf workerId={workerId} name={name} isAbout={({ id }) => id === workTurnId} />}
      </div>
    </div>
  );
}
