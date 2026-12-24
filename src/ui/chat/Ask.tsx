import { useState, type FormEvent } from 'react';
import { PRODUCT, type ApprovalItem, type AskItem, type PlanItem, type QuestionItem } from '../../protocol/index.ts';
import { FixedIcon, Icon } from '../components/Icon.tsx';
import { request, useEngine } from '../client.ts';
import { focusInside } from '../lib/focus.ts';
import { cx } from '../lib/text.ts';
import { activeTab } from '../panes/workspace.ts';
import { openMenu } from '../shell/state.ts';
import { attempt } from './actions.ts';
import { Entering } from './Entering.tsx';
import { Exact, ReadAll } from './Exact.tsx';
import { Markdown } from './markdown/Markdown.tsx';
import { modeItems, modesAfterPlan } from './modes.ts';

/** Answers, and puts the focus back in the message box, because the button that had it is gone. */
async function answer(chatId: string, work: () => Promise<unknown>) {
  if ((await attempt(chatId, work)) && activeTab().about === chatId) focusInside(activeTab().id);
}

const naming = ({ chatId, turnId, id }: AskItem) => ({ chatId, turnId, itemId: id });

/** `unanswered` says why there is no answer, for when it is too late to give one. */
export function Approval({ item, unanswered }: { item: ApprovalItem; unanswered: string }) {
  if (item.state !== 'open') return <AnsweredApproval item={item} unanswered={unanswered} />;
  const give = (allowed: boolean, forProject = false) => answer(item.chatId, () => request('answerApproval', { ...naming(item), allowed, forProject }));
  return (
    <Entering as="section" kind="grow" className="approval" id={item.id} label="Approval">
      <p className="by">
        <FixedIcon name="shield" /> {PRODUCT} asks for your approval
        {item.helper && (
          <>
            , for the helper agent <Exact text={item.helper} />
          </>
        )}
      </p>
      <h3>
        <Exact text={item.title} />
      </h3>
      <ReadAll label="What will happen">
        <pre>
          <Exact text={item.detail} />
        </pre>
      </ReadAll>
      {item.reason && (
        <p className="why">
          <Exact text={item.reason} />
        </p>
      )}
      {item.note && (
        <p className="why">
          The agent says: “<Exact text={item.note} />”
        </p>
      )}
      {item.always && (
        <p className="why">
          “Always allow” also lets the agent do this later without a question: <Rule text={item.always} />.
        </p>
      )}
      <div className="answers">
        <button type="button" onClick={() => void give(false)}>
          Don’t allow
        </button>
        {/* Second, so that a quick Tab and Enter is never a yes for good. */}
        <button type="button" className="yes" onClick={() => void give(true)}>
          {item.address || item.always ? 'Allow once' : 'Allow'}
        </button>
        {(item.address || item.always) && (
          <button type="button" onClick={() => void give(true, true)}>
            {item.address ? 'Allow for this project' : 'Always allow'}
          </button>
        )}
      </div>
    </Entering>
  );
}

/** A rule in words. Code in it stands between backticks. */
const Rule = ({ text }: { text: string }) =>
  text.split('`').map((part, index) => (index % 2 ? <code key={index}><Exact text={part} /></code> : <Exact key={index} text={part} />));

/** One quiet line. What takes more lines, such as a push, opens below it. */
function AnsweredApproval({ item: { id, title, detail, always, allowed, forProject }, unanswered }: { item: ApprovalItem; unanswered: string }) {
  const [isOpen, setOpen] = useState(false);
  const isLong = detail.includes('\n');
  const said = allowed === null ? unanswered : forProject ? (always ? 'You always allow this in the project' : 'You allowed this for the project') : allowed ? 'You allowed this' : 'You did not allow this';
  return (
    <Entering as="div" kind="rise" className="msg answered" id={`${id}-answer`}>
      <p className="dim">
        <Icon name={allowed ? 'check' : 'close'} /> {said}: <Exact text={title} />
        {!isLong && (
          <>
            {' · '}
            <code>
              <Exact text={detail} />
            </code>
          </>
        )}
      </p>
      {isLong && (
        <button type="button" className="fold" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>
          <Icon name="chevron_right" />
          <span>What it was</span>
        </button>
      )}
      {isOpen && (
        <pre>
          <Exact text={detail} />
        </pre>
      )}
    </Entering>
  );
}

/** A plan waits until you say in which mode to go on, or what should differ. Until then nothing changes. */
export function Plan({ item, unanswered }: { item: PlanItem; unanswered: string }) {
  const [text, setText] = useState('');
  const [isOpen, setOpen] = useState(false);
  const chat = useEngine((state) => state.chats.get(item.chatId)?.chat);
  const agent = useEngine((state) => state.agents.find(({ id }) => id === chat?.agentId));
  const { all, proposed } = agent && chat ? modesAfterPlan(agent, chat.modelId) : { all: [], proposed: undefined };
  const give = (modeId: string | null) => answer(item.chatId, () => request('answerPlan', { ...naming(item), modeId, text: text.trim() || null }));

  const isWaiting = item.state === 'open';
  // One that you wanted to change has a newer one below it.
  const isOld = item.answer !== null && item.answer.modeId === null;
  const agreed = agent?.modes.find(({ id }) => id === item.answer?.modeId);
  const said = agreed ? `You agreed. It went on in ${agreed.name}` : isOld ? 'You asked for another plan' : unanswered;
  return (
    <Entering as="section" kind="grow" className={cx('card plan', isWaiting && 'ask')} id={item.id} label="Plan">
      <h3>
        <Icon name="checklist" />
        {isWaiting ? 'The plan is ready' : 'The plan'}
        {item.helper && <small> by the helper agent {item.helper}</small>}
      </h3>
      {isOld && (
        <button type="button" className="fold" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>
          <Icon name="chevron_right" />
          <span>What it was</span>
        </button>
      )}
      {(!isOld || isOpen) && <Markdown text={item.text} isStreaming={false} />}
      {!isWaiting && (
        <p className="dim">
          {said}
          {item.answer?.text ? `: “${item.answer.text}”` : '.'}
        </p>
      )}
      {isWaiting && (
        <>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (text.trim()) void give(null);
            }}
          >
            <input className="input" aria-label="What should be different" placeholder="Say what should be different" value={text} onChange={(event) => setText(event.target.value)} />
            <button className="text" disabled={!text.trim()}>
              Change the plan
            </button>
          </form>
          <div className="row">
            {proposed && (
              <button type="button" className="filled" onClick={() => void give(proposed.id)}>
                Go on in {proposed.name}
              </button>
            )}
            <button
              type="button"
              className="text"
              aria-haspopup="menu"
              onClick={(event) => openMenu(event.currentTarget, 'Go on in', modeItems(all, null, ({ id }) => void give(id)))}
            >
              Another mode
              <Icon name="keyboard_arrow_down" />
            </button>
          </div>
        </>
      )}
    </Entering>
  );
}

export function Question({ item, unanswered }: { item: QuestionItem; unanswered: string }) {
  const [chosen, setChosen] = useState<string[]>([]);
  const [text, setText] = useState('');

  if (item.state !== 'open') {
    const said = [...(item.answer?.choices ?? []), item.answer?.text].filter(Boolean).join(', ');
    return (
      <Entering as="div" kind="rise" className="msg" id={`${item.id}-answer`}>
        <p className="dim">
          <Icon name={said ? 'check' : 'close'} /> {item.question} {said ? `You chose “${said}”.` : `${unanswered}.`}
        </p>
      </Entering>
    );
  }

  const give = (choices: string[]) =>
    answer(item.chatId, () => request('answerQuestion', { ...naming(item), choices, text: text.trim() || null }));
  const choose = (label: string) => {
    if (!item.multiple) void give([label]);
    else setChosen((now) => (now.includes(label) ? now.filter((one) => one !== label) : [...now, label]));
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (chosen.length || text.trim()) void give(chosen);
  };
  const isShort = !item.multiple && item.options.every(({ description }) => !description);

  return (
    <Entering as="section" kind="grow" className="card ask" id={item.id} label="Question">
      <h3>
        <Icon name="help" />
        {item.question}
      </h3>
      <div className={isShort ? 'row' : 'options'}>
        {item.options.map(({ label, description }) =>
          isShort ? (
            <button key={label} type="button" className="filled" onClick={() => choose(label)}>
              {label}
            </button>
          ) : (
            <button
              key={label}
              type="button"
              className="option"
              aria-pressed={item.multiple ? chosen.includes(label) : undefined}
              onClick={() => choose(label)}
            >
              <span>
                <b>{label}</b>
                {description && <small>{description}</small>}
              </span>
              {chosen.includes(label) && <Icon name="check" />}
            </button>
          ),
        )}
      </div>
      <form onSubmit={submit}>
        <input
          className="input"
          aria-label="Your own answer"
          placeholder={item.multiple ? 'Add something' : 'Or write your own answer'}
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
        <button className="filled" disabled={!chosen.length && !text.trim()}>
          Answer
        </button>
      </form>
    </Entering>
  );
}
