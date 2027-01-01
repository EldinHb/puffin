import { useState, type FormEvent } from 'react';
import { PRODUCT, visible, type Access, type ApprovalItem, type AskItem, type LimitItem, type PlanItem, type QuestionItem, type RepositoryItem } from '../../protocol/index.ts';
import { FixedIcon, Icon } from '../components/Icon.tsx';
import { AgentMark } from '../components/Mark.tsx';
import { ANSWER_LATER, useAway, Waits } from '../components/Waits.tsx';
import { request, useEngine } from '../client.ts';
import { cx } from '../lib/text.ts';
import { openMenu, type MenuItem } from '../shell/state.ts';
import { useIsPhone } from '../theme/screen.ts';
import type { Asker } from '../team/members.ts';
import { useAnswering, useTicked, useTyped } from './answering.ts';
import { Entering } from './Entering.tsx';
import { Exact, ReadAll } from './Exact.tsx';
import { gistOf, RUN } from './exact.ts';
import { money, raised } from './limit.ts';
import { Markdown } from './markdown/Markdown.tsx';
import { MODE_ICONS, modeItems, modesAfterPlan } from './modes.ts';
import { WhatItBrings } from './Trust.tsx';
import { whoAndWhy } from './why.ts';
import { isAtWork } from './turns.ts';

const naming = ({ chatId, turnId, id }: AskItem | LimitItem) => ({ chatId, turnId, itemId: id });

/** The key that does the same in the Inbox and above the reply box. */
const letter = (hasKeys: boolean, key: string) => hasKeys && { 'data-letter': key, 'aria-keyshortcuts': key };

/** `unanswered` says why there is no answer, for when it is too late to give one. `from` is for what a worker of a team asks: it stands in the chat of the lead. */
export function Approval({ item, unanswered, from }: { item: ApprovalItem; unanswered: string; from?: Asker | undefined }) {
  if (item.state !== 'open') return <AnsweredApproval item={item} unanswered={unanswered} />;
  return <OpenApproval item={item} from={from} />;
}

function OpenApproval({ item, from }: { item: ApprovalItem; from: Asker | undefined }) {
  const { isInbox, hasKeys, give: carryOut } = useAnswering();
  const agent = useEngine(({ chats, agents }) => agents.find(({ id }) => id === chats.get(item.chatId)?.chat.agentId)?.name) ?? 'The agent';
  const who = item.byAgent ? agent : PRODUCT;
  const inChat = !from && !isInbox ? item.forChat : undefined;
  const give = (allowed: boolean, more: { forProject?: boolean; toAuto?: boolean; forChat?: boolean } = {}) =>
    carryOut(from?.chatId ?? item.chatId, () => request('answerApproval', { ...naming(item), allowed, ...more }), !allowed ? 'Not allowed' : more.forProject ? (item.isTool ? 'Agents do not ask for this tool any more' : 'Allowed for this project') : more.forChat ? 'Allowed in this chat' : 'Allowed');
  // A phone has one short row, so that a thumb that slips allows one thing at most. The wider answers are in a sheet.
  const isPhone = useIsPhone();
  const offersAlways = Boolean(item.address || (item.always && !item.isTool));
  const toAuto = item.canGoToAuto && !from && !isInbox;
  const chatRule = inChat && `You can also allow ${inChat} for the rest of this chat. Then ${PRODUCT} does not ask for those while the chat is in Auto with ${PRODUCT}’s safeguards, and nobody else looks at them. ${PRODUCT} keeps asking for the default branch, a push with force, deleting, merging, releases and publishing, and each time a helper agent wants to send something.`;
  const wider: MenuItem[] = [
    ...(item.isTool ? [{ text: 'Allow, and don’t ask again for this tool', sub: item.always!, run: () => void give(true, { forProject: true }) }] : []),
    ...(isPhone && offersAlways
      ? [{ text: item.address ? 'Allow for this project' : 'Always allow', sub: item.always && !item.isTool ? `Covers ${item.always.replaceAll('`', '')}.` : 'From now on, in this project.', run: () => void give(true, { forProject: true }) }]
      : []),
    ...(isPhone && inChat ? [{ text: `Allow ${visible(inChat)} in this chat`, sub: chatRule, run: () => void give(true, { forChat: true }) }] : []),
    ...(isPhone && toAuto ? [{ text: 'Allow, and switch this chat to Auto', sub: `The agent judges by itself what is safe, and ${PRODUCT} adds no questions about commands or files.`, run: () => void give(true, { toAuto: true }) }] : []),
  ];
  return (
    <Entering as="section" kind="grow" className="approval" id={item.id} label="Approval">
      <p className="by">
        <FixedIcon name="shield" /> {who} asks for your approval
        {from && (
          <>
            , for <AgentMark {...from.look} isFixed /> <Exact text={from.name} />
          </>
        )}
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
      <p className="why">
        <Exact text={whoAndWhy(who, item, from !== undefined)} />
      </p>
      {item.note && (
        <p className="why">
          {from ? <Exact text={from.name} /> : 'The agent'} says: “<Exact text={item.note} />”
        </p>
      )}
      {!isPhone && item.always && !item.isTool && (
        <p className="why">
          “Always allow” covers <Rule text={item.always} />.
        </p>
      )}
      {!isPhone && inChat && (
        <p className="why">
          <Exact text={chatRule!} />
        </p>
      )}
      <Waits className={cx('answers', isPhone && 'short')} note={ANSWER_LATER}>
        <button type="button" {...letter(hasKeys, 'D')} onClick={() => void give(false)}>
          Don’t allow {hasKeys && <small aria-hidden="true">D</small>}
        </button>
        {/* Second, so that a quick Tab and Enter is never a yes for good. */}
        <button type="button" className="yes" {...letter(hasKeys, 'A')} onClick={() => void give(true)}>
          {item.address || inChat || (item.always && !item.isTool) ? 'Allow once' : 'Allow'} {hasKeys && <small aria-hidden="true">A</small>}
        </button>
        {wider.length > 0 && (
          <button type="button" className="moreways" aria-haspopup="menu" aria-label="More answers" onClick={(event) => openMenu(event.currentTarget, 'More answers', wider, undefined, true)}>
            <Icon name="more_horiz" />
          </button>
        )}
        {!isPhone && offersAlways && (
          <button type="button" onClick={() => void give(true, { forProject: true })}>
            {item.address ? 'Allow for this project' : 'Always allow'}
          </button>
        )}
        {!isPhone && inChat && (
          <button type="button" className="forchat" onClick={() => void give(true, { forChat: true })}>
            <Exact text={`Allow ${inChat} in this chat`} />
          </button>
        )}
        {/* At the left, and last for Tab: never the one that is hit by habit. */}
        {!isPhone && toAuto && (
          <button type="button" className="auto" onClick={() => void give(true, { toAuto: true })}>
            Allow, and switch this chat to Auto
          </button>
        )}
      </Waits>
    </Entering>
  );
}

/** A rule in words. Code in it stands between backticks. */
const Rule = ({ text }: { text: string }) =>
  text.split('`').map((part, index) => (index % 2 ? <code key={index}><Exact text={part} /></code> : <Exact key={index} text={part} />));

/** One quiet line at every width, that opens to all of it. */
function AnsweredApproval({ item, unanswered }: { item: ApprovalItem; unanswered: string }) {
  return (
    <Entering as="div" kind="rise" className="msg answered" id={`${item.id}-answer`}>
      <AnsweredLine item={item} unanswered={unanswered} />
    </Entering>
  );
}

/** Without `unanswered` it stands in a list of what was allowed. */
function AnsweredLine({ item: { title, detail, always, allowed, forProject, isTool, forChat, wasForChat }, unanswered }: { item: ApprovalItem; unanswered?: string }) {
  const [isOpen, setOpen] = useState(false);
  const said = allowed === null ? unanswered : forProject ? (isTool ? 'You allowed this tool from then on' : always ? 'You always allow this in the project' : 'You allowed this for the project') : wasForChat ? `You allowed ${forChat} in this chat` : allowed ? 'You allowed this' : 'You did not allow this';
  const { folder, first, more } = gistOf(detail);
  return (
    <>
      <button type="button" className="fold line" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>
        <Icon name="chevron_right" />
        <span>
          <Icon name={allowed ? 'check' : 'close'} /> {(unanswered !== undefined || forProject || wasForChat) && `${said}: `}
          <Exact text={title} />
          {!isOpen && (
            <>
              {' · '}
              <code>
                {folder && '… '}
                <Exact text={first} />
                {more && ' …'}
              </code>
            </>
          )}
        </span>
      </button>
      {isOpen && (
        <pre tabIndex={0} role="group" aria-label="What it was">
          <Exact text={detail} />
        </pre>
      )}
    </>
  );
}

/** What the user allowed, one or several in a row. Together they are one line, that opens to a line for each. */
export function Allowed({ items }: { items: ApprovalItem[] }) {
  const [isOpen, setOpen] = useState(false);
  const what = items.every(({ title }) => title === RUN) ? 'commands' : 'things';
  const last = items.at(-1)!;
  return (
    <>
      <Entering as="div" kind="rise" className="msg answered" id={`${items[0]!.id}-answer`}>
        {items.length > 1 && (
          <button type="button" className="fold line" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>
            <Icon name="chevron_right" />
            <span>
              <Icon name="check" /> You allowed {items.length} {what}
            </span>
          </button>
        )}
        {items.length === 1 && <AnsweredLine item={items[0]!} unanswered="" />}
        {items.length > 1 && isOpen && (
          <ul>
            {items.map((item) => (
              <li key={item.id}>
                <AnsweredLine item={item} />
              </li>
            ))}
          </ul>
        )}
      </Entering>
      {last.wentToAuto && (
        <Entering as="div" kind="rise" className="msg told" id={`${last.id}-auto`}>
          <Icon name={MODE_ICONS.auto} />
          <p>You switched this chat to Auto. The agent judges by itself what is safe, and Puffin adds no questions about commands or files.</p>
        </Entering>
      )}
    </>
  );
}

const MAY: Record<Access, string> = { change: 'to change', read: 'only to read' };
const GIVES: Record<Access, string> = { change: 'Let it change files', read: 'Only read' };

/** The agent asks for another repository. One yes also trusts its folder, so what that brings is in the same question. */
export function AskedRepository({ item, unanswered }: { item: RepositoryItem; unanswered: string }) {
  const { give: carryOut } = useAnswering();
  const [forProject, setForProject] = useState(false);
  const repository = useEngine((state) => state.repositories.find(({ id }) => id === item.repositoryId));
  const project = useEngine((state) => state.projects.find(({ id }) => id === state.chats.get(item.chatId)?.chat.projectId));
  if (!repository) return null;
  const { name, folder, trustedAt, brings } = repository;

  if (item.state !== 'open') {
    const { answer } = item;
    const said = answer ? `You added ${name}, ${MAY[answer.access]}${answer.forProject ? ', also for new chats in this project' : ''}.` : item.state === 'answered' ? `You did not add ${name}.` : `${name}: ${unanswered.toLowerCase()}.`;
    return (
      <Entering as="div" kind="rise" className="msg" id={`${item.id}-answer`}>
        <p className="dim">
          <Icon name={answer ? 'check' : 'close'} /> {said}
        </p>
      </Entering>
    );
  }

  const give = (access: Access | null) =>
    carryOut(item.chatId, () => request('answerRepository', { ...naming(item), answer: access && { access, forProject, trusts: trustedAt === null ? brings : null } }), 'Answered');
  const other: Access = item.access === 'change' ? 'read' : 'change';
  return (
    <Entering as="section" kind="grow" className="approval" id={item.id} label="Repository">
      <p className="by">
        <FixedIcon name="folder" /> The agent asks for another repository
        {item.helper && (
          <>
            , for the helper agent <Exact text={item.helper} />
          </>
        )}
      </p>
      <h3>
        Let the agent {item.access === 'read' ? 'read' : 'work in'} <Exact text={name} /> too?
      </h3>
      <p>
        <code>
          <Exact text={folder} />
        </code>
      </p>
      <p className="why">
        The agent says: “<Exact text={item.note} />”
      </p>
      {trustedAt === null && <WhatItBrings repository={repository} isAsked />}
      {project && (
        <label className="also">
          <input type="checkbox" checked={forProject} onChange={(event) => setForProject(event.target.checked)} />
          Also for new chats in {project.name}
        </label>
      )}
      <Waits className="answers" note={ANSWER_LATER}>
        <button type="button" onClick={() => void give(null)}>
          Don’t add
        </button>
        <button type="button" onClick={() => void give(other)}>
          {GIVES[other]}
        </button>
        <button type="button" className="yes" onClick={() => void give(item.access)}>
          {GIVES[item.access]}
        </button>
      </Waits>
    </Entering>
  );
}

/** The chat stopped at its limit, and stays so until you decide. */
export function Limit({ item }: { item: LimitItem }) {
  const { give: carryOut } = useAnswering();
  const hasLimit = useEngine((state) => state.chats.get(item.chatId)?.chat.limit != null);
  if (item.state === 'answered') {
    const { raisedTo, limit } = item;
    // The $5 that every chat once had went away by itself.
    const stopped = hasLimit ? 'You stopped it here. The work so far is kept.' : 'It stopped here. This chat has no limit any more.';
    const said = raisedTo === null ? stopped : raisedTo === 'none' ? 'You took the limit away.' : `You allowed ${money(raisedTo - limit)} more.`;
    return (
      <Entering as="div" kind="rise" className="msg" id={`${item.id}-answer`}>
        <p className="dim">
          <Icon name={item.raisedTo === null ? 'pause_circle' : 'check'} /> {said}
        </p>
      </Entering>
    );
  }
  const more = raised(item);
  const give = (limit: number | 'none' | null) => void carryOut(item.chatId, () => request('answerLimit', { ...naming(item), limit }), limit === null ? 'Stopped here' : 'It goes on');
  return (
    <Entering as="section" kind="grow" className="card ask" id={item.id} label="Limit">
      <h3>
        <Icon name="pause_circle" />
        Stopped at the {money(item.limit)} limit
      </h3>
      <p>This chat used about ${item.used.toFixed(2)}. The work so far is kept.</p>
      <Waits className="row" note={ANSWER_LATER}>
        <button type="button" className="filled" onClick={() => give(more)}>
          Allow {money(more - item.limit)} more
        </button>
        <button type="button" className="text" onClick={() => give('none')}>
          Go on without a limit
        </button>
        <button type="button" className="text" onClick={() => give(null)}>
          Stop here
        </button>
      </Waits>
    </Entering>
  );
}

/** A plan waits until you say in which mode to go on, or what should differ. Until then nothing changes. */
export function Plan({ item, unanswered }: { item: PlanItem; unanswered: string }) {
  const { hasKeys, give: carryOut } = useAnswering();
  const [text, setText] = useTyped(item.id);
  const [isOpen, setOpen] = useState(false);
  const chat = useEngine((state) => state.chats.get(item.chatId)?.chat);
  const agent = useEngine((state) => state.agents.find(({ id }) => id === chat?.agentId));
  const { all, proposed } = agent && chat ? modesAfterPlan(agent, chat.modelId) : { all: [], proposed: undefined };
  const give = (modeId: string | null) => carryOut(item.chatId, () => request('answerPlan', { ...naming(item), modeId, text: text.trim() || null }), modeId ? 'Agreed' : 'Asked for another plan');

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
          <Waits
            as="form"
            onSubmit={(event) => {
              event.preventDefault();
              if (text.trim()) void give(null);
            }}
          >
            <input className="input" {...letter(hasKeys, 'R')} aria-label="What should be different" placeholder="Say what should be different" value={text} onChange={(event) => setText(event.target.value)} />
            <button className="text" disabled={!text.trim()}>
              Change the plan
            </button>
          </Waits>
          <Waits className="row" note={ANSWER_LATER}>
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
          </Waits>
        </>
      )}
    </Entering>
  );
}

/** How a question ended that the agent did not wait for. */
function endOf({ meanwhile, answer, settled }: QuestionItem): { icon: 'check' | 'close'; said: string } | null {
  switch (settled?.how) {
    case 'fine':
      return { icon: 'check', said: `You said it is fine as it is: “${meanwhile}”` };
    case 'taken-back':
      return { icon: 'close', said: `Not needed any more. The agent says: “${settled.why}”` };
    case 'accepted':
      return { icon: 'check', said: `You accepted the work, made with “${meanwhile}”` };
    case 'thrown-away':
      return { icon: 'close', said: 'Not needed any more, because you threw the work away.' };
    case 'answered':
      return answer && !answer.choices.length && !answer.text ? { icon: 'check', said: 'You answered with files.' } : null;
    case undefined:
      return null;
  }
}

export function Question({ item, unanswered }: { item: QuestionItem; unanswered: string }) {
  const { hasKeys, give: carryOut } = useAnswering();
  const [chosen, toggle] = useTicked(item.id);
  const [text, setText] = useTyped(item.id);
  const isOver = useEngine((state) => {
    const chat = state.chats.get(item.chatId);
    return chat !== undefined && !isAtWork(chat);
  });
  const { meanwhile } = item;
  const away = useAway();

  if (item.state !== 'open') {
    const answered = [...(item.answer?.choices ?? []), item.answer?.text].filter(Boolean).join(', ');
    const { icon, said } = endOf(item) ?? { icon: answered ? ('check' as const) : ('close' as const), said: answered ? `You chose “${answered}”.` : `${unanswered}.` };
    return (
      <Entering as="div" kind="rise" className="msg" id={`${item.id}-answer`}>
        <p className="dim">
          <Icon name={icon} /> {item.question} {said}
        </p>
      </Entering>
    );
  }

  const give = (choices: string[]) =>
    carryOut(item.chatId, () => request('answerQuestion', { ...naming(item), choices, text: text.trim() || null }), 'Answered');
  const choose = (label: string) => {
    if (!item.multiple) void give([label]);
    else toggle(label);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (chosen.length || text.trim()) void give(chosen);
  };
  const isShort = !item.multiple && item.options.every(({ description }) => !description);

  return (
    <Entering as="section" kind="grow" className={cx('card ask', meanwhile !== undefined && 'calm')} id={item.id} label="Question">
      <h3>
        <Icon name="help" />
        {item.question}
      </h3>
      {meanwhile !== undefined && (
        <p>
          {isOver ? 'The agent went on without it' : 'The agent goes on'}: “{meanwhile}”
        </p>
      )}
      <Waits className={isShort ? 'row' : 'options'}>
        {item.options.map(({ label, description }, index) =>
          isShort ? (
            <button key={label} type="button" className="filled" {...letter(hasKeys && index < 9, `${index + 1}`)} onClick={() => choose(label)}>
              {label}
              {hasKeys && index < 9 && <kbd aria-hidden="true">{index + 1}</kbd>}
            </button>
          ) : (
            <button
              key={label}
              type="button"
              className="option"
              aria-pressed={item.multiple ? chosen.includes(label) : undefined}
              {...letter(hasKeys && index < 9, `${index + 1}`)}
              onClick={() => choose(label)}
            >
              <span>
                <b>{label}</b>
                {description && <small>{description}</small>}
              </span>
              {chosen.includes(label) && <Icon name="check" />}
              {hasKeys && index < 9 && <kbd aria-hidden="true">{index + 1}</kbd>}
            </button>
          ),
        )}
      </Waits>
      <Waits as="form" onSubmit={submit}>
        <input
          className="input"
          {...letter(hasKeys, 'R')}
          aria-label="Your own answer"
          placeholder={item.multiple ? 'Add something' : 'Or write your own answer'}
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
        <button className="filled" disabled={!chosen.length && !text.trim()}>
          Answer
        </button>
      </Waits>
      {meanwhile !== undefined && (
        <Waits className="row fine">
          <button type="button" className="text" onClick={() => void carryOut(item.chatId, () => request('leaveQuestion', naming(item)), 'Left as it is')}>
            Fine as it is
          </button>
          {isOver && <small>An answer starts the agent again.</small>}
        </Waits>
      )}
      {away && <p className="dim awaynote">{ANSWER_LATER}</p>}
    </Entering>
  );
}
