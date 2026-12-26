import { useState } from 'react';
import type { Agent, ProposedWorker, TeamItem } from '../../protocol/index.ts';
import { answer } from '../chat/actions.ts';
import { effortItems, modelItems, shortName } from '../chat/Composer.tsx';
import { Entering } from '../chat/Entering.tsx';
import { LIMITS, limitName, money } from '../chat/limit.ts';
import { totalUse } from '../chat/turns.ts';
import { request, useEngine } from '../client.ts';
import { Icon } from '../components/Icon.tsx';
import { AgentMark } from '../components/Mark.tsx';
import { Switch } from '../components/Switch.tsx';
import { listed, plural } from '../lib/text.ts';
import { openMenu, type MenuItem } from '../shell/state.ts';
import { AtWork } from './AtWork.tsx';
import { useMade } from './follow.ts';
import { broughtBy, lookOf, peopleBefore } from './members.ts';
import { ASKS, modelOf, otherwise, unpriced, whyNotMode, withAgent, withModel, type Choice, type TeamMode } from './plan.ts';

const nameOf = (agents: Agent[], one: Choice) => {
  const agent = agents.find(({ id }) => id === one.agentId);
  const model = modelOf(agents, one);
  return [agent?.name ?? one.agentId, model && shortName(model.name)].filter(Boolean).join(', ');
};

/** The agent proposes a team. After your yes the same place shows how it does. */
export function TeamProposal({ item, unanswered }: { item: TeamItem; unanswered: string }) {
  if (item.state === 'open') return <OpenProposal item={item} />;
  if (item.answer?.isStarted) {
    return (
      <>
        <Approved item={item} />
        <AtWork chatId={item.chatId} itemId={item.id} />
      </>
    );
  }
  const text = item.answer?.text;
  const [asked, no] = item.isMore ? ['More workers were proposed', 'You wanted no more workers.'] : ['A team was proposed', 'You let the agent work alone.'];
  const said = !item.answer ? `${asked}. ${unanswered}.` : text ? `You wanted another plan: “${text}”.` : no;
  return (
    <Entering as="div" kind="rise" className="msg" id={`${item.id}-answer`}>
      <p className="dim">
        <Icon name="close" /> {said}
      </p>
    </Entering>
  );
}

function OpenProposal({ item }: { item: TeamItem }) {
  const { chatId, turnId, id: itemId, workers, isMore = false } = item;
  const agents = useEngine((state) => state.agents);
  const [chosen, setChosen] = useState<Record<string, Choice>>({});
  const [mode, setMode] = useState<TeamMode>(item.mode === 'auto' ? 'edits' : item.mode);
  const [withReview, setReview] = useState(true);
  /** Undefined leaves the limit of the chat as it is. */
  const [limit, setLimit] = useState<number | null | undefined>(undefined);
  const [text, setText] = useState('');
  const left = useMade((state) => {
    const chat = state.chats.get(chatId);
    return chat?.chat.limit == null ? null : Math.max(0, chat.chat.limit - (totalUse(chat)?.dollars ?? 0));
  });
  const there = useMade((state) => peopleBefore(state.chats.get(chatId), item));
  const setups = useMade((state) => state.chats.get(chatId)?.chat.repositories.flatMap(({ repositoryId }) => state.repositories.find(({ id }) => id === repositoryId)?.setup ?? []) ?? []);

  const choiceOf = ({ name, agentId, modelId, effortId }: ProposedWorker): Choice => chosen[name] ?? { name, agentId, modelId, effortId };
  const team = workers.filter(({ isReviewer }) => withReview || !isReviewer);
  const builders = workers.filter(({ isReviewer }) => !isReviewer).map(choiceOf);
  const reviewer = workers.find(({ isReviewer }) => isReviewer);
  const give = (isYes: boolean) =>
    void answer(chatId, () =>
      request('answerTeam', { chatId, turnId, itemId, answer: isYes ? { workers: workers.map(choiceOf), mode, withReview, ...(limit !== undefined && { limit }) } : null, text: text.trim() || null }),
    );

  const pickWorker = (anchor: HTMLElement, worker: ProposedWorker) => {
    const now = choiceOf(worker);
    const agent = agents.find(({ id }) => id === now.agentId);
    const set = (next: Choice) => setChosen((all) => ({ ...all, [worker.name]: next }));
    const efforts = agent ? effortItems(agent, now.modelId, now.effortId, (effortId) => set({ ...now, effortId })) : [];
    openMenu(anchor, `Agent for ${worker.name}`, [
      { head: 'Agent' },
      ...agents.map((one): MenuItem => ({ text: one.name, checked: one.id === now.agentId, cannot: item.withoutAgents.find(({ agentId }) => agentId === one.id)?.reason ?? one.problem?.message ?? null, run: () => set(withAgent(now, one)) })),
      ...(agent ? [{ head: 'Model' }, ...modelItems(anchor, agent, now.modelId, (modelId) => set(withModel(now, agent, agent.models.find(({ id }) => id === modelId)!)))] : []),
      ...(efforts.length ? [{ head: 'Effort' }, ...efforts] : []),
    ]);
  };
  const pickMode = (anchor: HTMLElement) =>
    openMenu(
      anchor,
      'How much they ask',
      (Object.keys(ASKS) as TeamMode[]).map((one) => ({ text: ASKS[one].name, sub: ASKS[one].description, checked: one === mode, cannot: whyNotMode(agents, builders, one), run: () => setMode(one) })),
    );

  // From the chat, until the user chooses something here.
  const now = limit === undefined ? left : limit;
  const amounts = [...new Set([...LIMITS, item.suggestedLimit])].sort((a, b) => a - b);
  const pickLimit = (anchor: HTMLElement) =>
    openMenu(anchor, 'Limit', [
      { head: 'All together stop and ask me after' },
      ...(left === null ? [] : [{ text: `${money(left)}, what is left in this chat`, checked: limit === undefined, run: () => setLimit(undefined) }]),
      ...amounts.map((one): MenuItem => ({ text: money(one), checked: limit === one, run: () => setLimit(one) })),
      { text: 'No limit', checked: now === null, run: () => setLimit(null) },
    ]);

  const facts = [
    isMore
      ? `${listed(team.map(({ name }) => name))} ${team.length === 1 ? 'joins the team, in a copy of its own' : 'join the team, each in a copy of its own'}. The others go on as they are.`
      : `${plural(team.length, 'agent')} ${team.length === 1 ? 'works' : 'work'}, each in a copy of its own.`,
    setups.length > 0 && `Each copy first runs ${listed(setups.map((one) => `“${one}”`))}.`,
    withReview && reviewer && `${reviewer.name} can only read, and did not write any of it.`,
    item.mode === 'auto' && 'This chat is in Auto, but agents in a team do not get that.',
    ...otherwise(agents, builders, mode),
    now !== null && unpriced(agents, team.map(choiceOf)),
  ].filter(Boolean);

  return (
    <Entering as="section" kind="grow" className="card teamplan" id={itemId} label={isMore ? 'Plan for more workers' : 'Plan for a team'}>
      <h3>{isMore ? 'More for the team to do' : 'Plan'}</h3>
      <ol className="tasks">
        {item.tasks.map(({ title, text, worker, after }) => {
          const index = workers.findIndex(({ name }) => name === worker);
          return (
            <PlanTask key={title} title={title} text={text} sub={[worker, after.length > 0 && `after ${listed(after.map((one) => `“${one}”`))}`].filter(Boolean).join(', ')}>
              <AgentMark {...lookOf(worker, there + index, false)} />
            </PlanTask>
          );
        })}
        {reviewer && (
          <li className={withReview ? undefined : 'off'}>
            <AgentMark {...lookOf(reviewer.name, 0, true)} />
            <span>
              <b>Review the work</b>
              <small>{withReview ? reviewer.name : 'Nobody looks at it but you'}</small>
            </span>
            <Switch isOn={withReview} label="Review the work" onChange={setReview} />
          </li>
        )}
      </ol>
      <h3>{isMore ? 'New in the team' : 'Team'}</h3>
      <div className="row">
        {team.map((worker) => (
          <button key={worker.name} type="button" className="chip" aria-haspopup="menu" onClick={(event) => pickWorker(event.currentTarget, worker)}>
            <span>
              {worker.name}: {nameOf(agents, choiceOf(worker))}
            </span>
            <Icon name="keyboard_arrow_down" />
          </button>
        ))}
        <button type="button" className="chip" aria-haspopup="menu" aria-label={`How much they ask: ${ASKS[mode].name}`} data-tip={ASKS[mode].description} onClick={(event) => pickMode(event.currentTarget)}>
          <span>{ASKS[mode].name}</span>
          <Icon name="keyboard_arrow_down" />
        </button>
      </div>
      <p className="dim">{facts.join(' ')}</p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (text.trim()) give(false);
        }}
      >
        <input className="input" aria-label="What should be different" placeholder="Say what should be different" value={text} onChange={(event) => setText(event.target.value)} />
        <button className="text" disabled={!text.trim()}>
          Change the plan
        </button>
      </form>
      <div className="row end">
        <button type="button" className="text" aria-haspopup="menu" aria-label={`Limit: ${limitName(now)}`} onClick={(event) => pickLimit(event.currentTarget)}>
          {limitName(now)}
          <Icon name="keyboard_arrow_down" />
        </button>
        <button type="button" className="text" onClick={() => give(false)}>
          {isMore ? 'No more workers' : 'Without a team'}
        </button>
        <button type="button" className="filled" onClick={() => give(true)}>
          {isMore ? 'Add to the team' : 'Approve and start'}
        </button>
      </div>
    </Entering>
  );
}

/** One task in words of the agent. Opens to all that has to be done. */
function PlanTask({ title, text, sub, children }: { title: string; text: string; sub: string; children: React.ReactNode }) {
  const [isOpen, setOpen] = useState(false);
  return (
    <li>
      <button type="button" className="task" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>
        {children}
        <span>
          <b>{title}</b>
          <small>{sub}</small>
        </span>
        <Icon name="chevron_right" />
      </button>
      {isOpen && <p className="dim">{text}</p>}
    </li>
  );
}

/** One line, that opens to what was agreed. */
function Approved({ item }: { item: TeamItem }) {
  const [isOpen, setOpen] = useState(false);
  const agents = useEngine((state) => state.agents);
  // What was chosen is with the workers. Of an earlier team only the proposal is left.
  const { team, there } = useMade((state) => {
    const lead = state.chats.get(item.chatId);
    return { team: lead ? broughtBy(lead, item).map(({ chat }) => ({ name: chat.title, agentId: chat.agentId, modelId: chat.modelId, effortId: chat.effortId, isReviewer: chat.lead!.isReviewer })) : [], there: peopleBefore(lead, item) };
  });
  const count = item.tasks.length + team.filter(({ isReviewer }) => isReviewer).length;
  return (
    <Entering as="div" kind="rise" className="msg" id={`${item.id}-answer`}>
      <button type="button" className="fold" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>
        <Icon name="chevron_right" />
        <span>
          {item.isMore ? 'You added to the team' : 'You approved the plan'}: {plural(count, 'task')}
          {team.length > 0 && `, ${plural(team.length, 'agent')}`}
        </span>
      </button>
      {isOpen && (
        <div className="fold-body">
          <ol className="tasks">
            {item.tasks.map(({ title, text, worker }) => (
              <PlanTask key={title} title={title} text={text} sub={worker}>
                <AgentMark {...lookOf(worker, there + item.workers.findIndex(({ name }) => name === worker), false)} />
              </PlanTask>
            ))}
          </ol>
          {team.length > 0 && (
            <ul className="row">
              {team.map((one) => (
                <li key={one.name} className="chip flat">
                  {one.name}: {nameOf(agents, one)}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Entering>
  );
}
