import { Fragment, useId, useRef, useState, type ReactNode } from 'react';
import { chosenFor, nearlyFull, onlineWords, pastWords, specialistsFor, stagesOf, type Attachment, type ProposedWorker, type TeamItem } from '../../protocol/index.ts';
import { answer } from '../chat/actions.ts';
import { effortItems, modelItems, withWhat } from '../chat/Composer.tsx';
import { FileButtons } from '../chat/Files.tsx';
import { Entering } from '../chat/Entering.tsx';
import { limitChoices, limitItems, limitName, raised } from '../chat/limit.ts';
import { totalUse } from '../chat/turns.ts';
import { request, useEngine } from '../client.ts';
import { Icon } from '../components/Icon.tsx';
import { AgentMark } from '../components/Mark.tsx';
import { Switch } from '../components/Switch.tsx';
import { ANSWER_LATER, Waits } from '../components/Waits.tsx';
import { cx, listed, plural, withNames } from '../lib/text.ts';
import { openMenu, say, type MenuItem } from '../shell/state.ts';
import { askItems, MODE_ICONS } from '../chat/modes.ts';
import { AskFull } from '../components/AskFull.tsx';
import { AtWork } from './AtWork.tsx';
import { useMade } from './follow.ts';
import { broughtBy, lookOf, peopleBefore, widerIn, workersOf } from './members.ts';
import { approvedMode, ASKS, backTo, fitOf, fitWords, fullWords, isWider, namesOf, otherSentences, otherwise, sameMaker, startsIn, unpriced, whyNotMode, withAgent, withModel, type Choice, type TeamMode } from './plan.ts';
import { lookOfSpecialist, type Look } from './specialists.ts';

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

/** Why a reviewer is there, when the agent of the chat does not say it. */
const whyReviewer = (agentId: string, builders: { agentId: string }[]) => (builders.some((one) => one.agentId === agentId) ? 'reads what others built' : 'a different agent than the ones that built it');

function OpenProposal({ item }: { item: TeamItem }) {
  const { chatId, turnId, id: itemId, workers, tasks, isMore = false } = item;
  const agents = useEngine((state) => state.agents);
  const specialists = useEngine((state) => state.specialists);
  const chat = useEngine((state) => state.chats.get(chatId)!.chat);
  const [chosen, setChosen] = useState<Record<string, Choice & { note: string | null }>>({});
  const [mode, setMode] = useState<TeamMode>(startsIn(item.mode));
  const [asksForFull, setAsksForFull] = useState(false);
  const modeChip = useRef<HTMLButtonElement>(null);
  /** Names of those that only read, and that the user does not want. */
  const [left, setLeft] = useState<string[]>([]);
  /** Undefined leaves the limit of the chat as it is. */
  const [limit, setLimit] = useState<number | null | undefined>(undefined);
  const [text, setText] = useState('');
  const [openedAt] = useState(() => Date.now());
  const ids = useId();
  const used = useMade((state) => {
    const chat = state.chats.get(chatId);
    return (chat && totalUse(chat)?.dollars) ?? 0;
  });
  const there = useMade((state) => peopleBefore(state.chats.get(chatId), item));
  /** Who is in the team that these join. A plan for more workers can give them tasks too, and they are not among its own. */
  const inTeam = useMade((state) => {
    const lead = isMore ? state.chats.get(chatId) : undefined;
    return lead ? workersOf(lead).map(({ chat }) => ({ name: chat.title, specialistId: chat.lead!.specialistId, isReviewer: chat.lead!.isReviewer })) : [];
  });
  /** The widest that the team of now works in, for those that join it. */
  const teamMode = useMade((state) => {
    const lead = isMore ? state.chats.get(chatId) : undefined;
    const wider = lead ? widerIn(lead, state.agents).wider : [];
    return wider.find((one) => one.mode === 'full')?.mode ?? wider[0]?.mode ?? null;
  });
  const setups = useMade((state) => state.chats.get(chatId)?.chat.repositories.flatMap(({ repositoryId }) => state.repositories.find(({ id }) => id === repositoryId)?.setup ?? []) ?? []);

  const known = specialistsFor(specialists, chat.projectId);
  const choiceOf = ({ name, specialistId, agentId, modelId, effortId }: ProposedWorker): Choice => {
    const now = chosen[name] ?? { specialistId, agentId, modelId, effortId };
    return { name, ...(now.specialistId && { specialistId: now.specialistId }), agentId: now.agentId, modelId: now.modelId, effortId: now.effortId };
  };
  // Nobody who joins gets the name of one who is there, also not of one who only reads.
  const names = namesOf(workers, chosen, specialists, inTeam.map(({ name }) => name));
  const team = workers.filter(({ isReviewer, name }) => !isReviewer || !left.includes(name));
  const proposed = workers.filter(({ isReviewer }) => !isReviewer);
  const builders = proposed.map(choiceOf);
  const reviewers = workers.filter(({ isReviewer }) => isReviewer);
  const withReview = team.some(({ isReviewer }) => isReviewer);
  /** Who built it can be another than in the plan, and then what the plan says about the reviewer is old. */
  const isBuiltAsProposed = proposed.every(({ agentId }, index) => agentId === builders[index]!.agentId);
  const noteOf = ({ name, note, isReviewer }: ProposedWorker, choice: Choice) => {
    if (!isReviewer) return chosen[name] ? chosen[name].note : (note ?? null);
    const isSame = sameMaker(agents, choice, builders);
    return isSame && !chosen[name] && isBuiltAsProposed && note ? note : isSame;
  };
  const lookNow = (worker: ProposedWorker) => lookOf({ ...worker, ...choiceOf(worker), name: names[worker.name]! }, there + workers.indexOf(worker));

  const give = (isYes: boolean) => {
    // Without anybody who reads, all are named: the answer says that nobody reviews.
    const chosenTeam = (withReview ? team : workers).map(choiceOf);
    return void answer(chatId, () =>
      request('answerTeam', { chatId, turnId, itemId, answer: isYes ? { workers: chosenTeam, mode, ...(mode === 'full' && { agreesToFull: true as const }), withReview, ...(limit !== undefined && { limit }) } : null, text: text.trim() || null }),
    );
  };

  const pickWorker = (anchor: HTMLElement, worker: ProposedWorker) => {
    const now = choiceOf(worker);
    const agent = agents.find(({ id }) => id === now.agentId);
    const set = (next: Choice, note: string | null = null) => setChosen((all) => ({ ...all, [worker.name]: { ...next, note } }));
    const efforts = agent ? effortItems(agent, now.modelId, now.effortId, (effortId) => set({ ...now, effortId })) : [];
    const cannot = item.withoutAgents.map(({ agentId }) => ({ agentId, why: 'cannot work in this team' }));
    const others = worker.isReviewer ? reviewers.filter((one) => one !== worker).map((one) => choiceOf(one).specialistId) : [];
    const choices = specialists.filter((one) => known.includes(one) || one.id === now.specialistId).filter((one) => !worker.isReviewer || !one.mayChange);
    const reset = () => setChosen((all) => Object.fromEntries(Object.entries(all).filter(([name]) => name !== worker.name)));
    const back = backTo(agents, item.withoutAgents, worker, now);
    openMenu(anchor, `Who does it: ${names[worker.name]}`, [
      ...(back ? [{ text: back.text, sub: back.sub, run: () => (back.isSetting ? reset() : set({ ...now, ...back.choice }, worker.note ?? null)) }] : []),
      ...(choices.length ? [{ head: 'Specialist' }] : []),
      ...choices.map((one): MenuItem => ({
        text: one.name,
        icon: lookOfSpecialist(one.id, one.name).icon,
        checked: one.id === now.specialistId,
        cannot: !worker.isReviewer && !one.mayChange ? 'Only reads, and this task changes files' : others.includes(one.id) ? 'Looks at it already' : null,
        run: () => {
          if (one.id === worker.specialistId) return reset();
          const { note, ...choice } = chosenFor(one, chat, agents, worker.isReviewer ? builders.map(({ agentId }) => agentId) : [], cannot);
          set({ name: worker.name, specialistId: one.id, ...choice }, note);
        },
      })),
      { head: 'Agent' },
      ...agents.map((one): MenuItem => ({ text: one.name, sub: worker.isReviewer && one.staysOnline ? onlineWords(one) : null, checked: one.id === now.agentId, cannot: item.withoutAgents.find(({ agentId }) => agentId === one.id)?.reason ?? one.problem?.message ?? null, run: () => set(withAgent(now, one)) })),
      ...(agent ? [{ head: 'Model' }, ...modelItems(anchor, agent, now.modelId, (modelId) => set(withModel(now, agent, agent.models.find(({ id }) => id === modelId)!)))] : []),
      ...(efforts.length ? [{ head: 'Effort' }, ...efforts] : []),
    ]);
  };
  const chooseMode = (next: TeamMode) => {
    const asks = next === 'full' && mode !== 'full';
    setAsksForFull(asks);
    if (asks) return;
    setMode(next);
    // What it leads to is said elsewhere on the card.
    say([`How much they ask: ${ASKS[next].name}.`, ...otherwise(agents, named, next)].join(' '));
  };
  const pickMode = (anchor: HTMLElement) => openMenu(anchor, 'How much they ask', askItems(mode, chooseMode, (one) => whyNotMode(agents, builders, one)));
  const closeAsk = () => {
    setAsksForFull(false);
    modeChip.current?.focus();
  };

  // From the chat, until the user chooses something here.
  const now = limit === undefined ? chat.limit : limit;
  const offered = used < item.suggestedLimit ? item.suggestedLimit : raised({ limit: item.suggestedLimit, used });
  const pickLimit = (anchor: HTMLElement) =>
    openMenu(anchor, 'Limit', limitItems(limitChoices(now, used, null, offered), null, setLimit));

  /** The line below a row, while its chip has what the lead chose. */
  const choseOf = (worker: ProposedWorker): Chose | undefined => {
    const now = choiceOf(worker);
    const fit = fitOf(worker, now);
    return fit && { id: `${ids}${workers.indexOf(worker)}`, words: fitWords(agents, now, fit, 'gives') };
  };
  const chip = (worker: ProposedWorker) => {
    const choice = choiceOf(worker);
    return (
      <button type="button" className="chip" aria-haspopup="menu" aria-describedby={choseOf(worker)?.id} aria-label={`${names[worker.name]}: ${withWhat(agents, choice)}. Change`} onClick={(event) => pickWorker(event.currentTarget, worker)}>
        <span>{withWhat(agents, choice, chat.agentId)}</span>
        <Icon name="keyboard_arrow_down" />
      </button>
    );
  };
  const reasonOf = (worker: ProposedWorker, why: string | undefined) => (choiceOf(worker).specialistId === worker.specialistId ? why : 'you chose this one');

  const named = builders.map((one) => ({ ...one, name: names[one.name]! }));
  const chatKind = agents.find(({ id }) => id === chat.agentId)?.modes.find(({ id }) => id === chat.modeId)?.kind;
  const wider = teamMode ? `The team works in ${ASKS[teamMode].name}.` : isWider(chatKind) ? `This chat is in ${ASKS[chatKind].name}.` : null;
  /** Those of the team of now who get a task with this. */
  const also = [...new Set(tasks.flatMap(({ worker }) => (workers.some(({ name }) => name === worker) ? [] : [worker])))];
  const facts = [
    isMore && `${listed(team.map(({ name }) => names[name]!))} ${team.length === 1 ? 'joins the team, in a copy of its own' : 'join the team, each in a copy of its own'}.`,
    isMore && (also.length ? `${listed(also)} ${also.length === 1 ? 'gets' : 'get'} more to do too.` : 'The others go on as they are.'),
    !isMore && team.length > 1 && `${team.length} agents work on this, so it uses about ${team.length} times as much as one.`,
    pastWords(item.past),
    setups.length > 0 && `Each copy first runs ${listed(setups.map((one) => `“${one}”`))}.`,
    // Why the team is not as wide, until something else is chosen.
    builders.length > 0 && wider && mode === startsIn(item.mode) && `${wider} ${isMore ? 'Who joins starts' : 'The team starts'} in ${ASKS[startsIn(item.mode)].name}, unless you choose otherwise below.`,
    ...otherwise(agents, named, mode),
    unpriced(agents, team.map(choiceOf)),
  ].filter(Boolean);

  const seen: string[] = [];
  return (
    <Entering as="section" kind="grow" className="card teamplan" takesFocus id={itemId} label={isMore ? 'Plan for more workers' : 'Plan for a team'}>
      <h3>{isMore ? 'More for the team to do' : 'Plan'}</h3>
      <p>{withNames(item.note)}</p>
      <div className="tasks">
        {stagesOf(item).map((stage, index) => (
          <Fragment key={index}>
            <h4>{stage.name}</h4>
            <ol className="tasks">
              {stage.tasks.map((title) => {
                const { text, worker: name, why, after, files } = tasks.find((one) => one.title === title)!;
                const worker = workers.find((one) => one.name === name);
                const isAgain = seen.includes(name);
                seen.push(name);
                // What it waits for in this plan is clear from the order. The team of now can do some of it.
                const waits = after.filter((one) => !tasks.some((other) => other.title === one));
                const waiting = waits.length ? `, after ${listed(waits.map((one) => `“${one}”`))}` : '';
                // One who is in the team already is as it is: nothing to choose.
                if (!worker) {
                  const index = inTeam.findIndex((one) => one.name === name);
                  return <PlanTask key={title} title={title} text={text} files={files} look={lookOf(inTeam[index] ?? { name, isReviewer: false }, Math.max(0, index))} sub={`${[name, why].filter(Boolean).join(': ')}${waiting}`} />;
                }
                const reason = reasonOf(worker, why);
                return (
                  <PlanTask
                    key={title}
                    title={title}
                    text={text}
                    files={files}
                    look={lookNow(worker)}
                    sub={`${[names[name], reason].filter(Boolean).join(': ')}${waiting}`}
                    beside={isAgain ? <span className="again">{names[name]} again</span> : chip(worker)}
                    note={isAgain ? null : noteOf(worker, choiceOf(worker))}
                    chose={isAgain ? undefined : choseOf(worker)}
                  />
                );
              })}
              {stage.reviewers.map((name) => {
                const worker = workers.find((one) => one.name === name)!;
                const isLeft = left.includes(name);
                const note = noteOf(worker, choiceOf(worker));
                const reason = reasonOf(worker, worker.why ?? whyReviewer(choiceOf(worker).agentId, builders));
                return (
                  <li key={name} className={cx('planrow', isLeft && 'off')}>
                    <div className="task still">
                      <AgentMark {...lookNow(worker)} />
                      <span>
                        <b>{REVIEW}</b>
                        <small>{!isLeft ? `${names[name]}: ${reason}` : withReview ? `Without ${names[name]}` : 'Nobody looks at it but you'}</small>
                      </span>
                    </div>
                    {!isLeft && chip(worker)}
                    <Switch isOn={!isLeft} label={reviewers.length > 1 ? `${REVIEW}: ${names[name]}` : REVIEW} onChange={(isOn) => setLeft((all) => (isOn ? all.filter((one) => one !== name) : [...all, name]))} />
                    {!isLeft && <NoteLine note={note} />}
                    {!isLeft && <ChoseLine chose={choseOf(worker)} />}
                  </li>
                );
              })}
            </ol>
          </Fragment>
        ))}
      </div>
      {nearlyFull(agents, team.map((one) => choiceOf(one).agentId), openedAt).map((one) => (
        <NoteLine key={one} note={one} />
      ))}
      {facts.length > 0 && <p className="dim">{facts.join(' ')}</p>}
      <Waits
        as="form"
        onSubmit={(event) => {
          event.preventDefault();
          if (text.trim()) give(false);
        }}
      >
        <input className="input" aria-label="What should be different" placeholder="Say what should be different" value={text} onChange={(event) => setText(event.target.value)} />
        <button className="text" disabled={!text.trim()}>
          Change the plan
        </button>
      </Waits>
      {asksForFull && (
        <AskFull
          text={fullWords(named.length === 1 ? { builder: named[0]!.name } : null)}
          onYes={() => {
            setMode('full');
            closeAsk();
            say([`How much they ask: ${ASKS.full.name}.`, ...otherwise(agents, named, 'full')].join(' '));
          }}
          onNo={closeAsk}
        />
      )}
      <Waits className="row end" note={ANSWER_LATER}>
        {builders.length > 0 && (
          <button ref={modeChip} type="button" className={cx('chip', mode === 'full' && 'full')} aria-haspopup="menu" aria-label={`How much they ask: ${ASKS[mode].name}`} data-tip={ASKS[mode].description} onClick={(event) => pickMode(event.currentTarget)}>
            <Icon name={MODE_ICONS[mode]} />
            <span>{ASKS[mode].name}</span>
            <Icon name="keyboard_arrow_down" />
          </button>
        )}
        <span className="grow" />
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
      </Waits>
    </Entering>
  );
}

const REVIEW = 'Review the work';

const NoteLine = ({ note }: { note: string | null }) =>
  note && (
    <p className="dim warn">
      <Icon name="error" />
      <span>{note}</span>
    </p>
  );

interface Chose {
  /** Of the line, so that the chip has it as its description. */
  id?: string;
  words: string;
}

/** That the lead chose the model or effort, and why. Not a warning. */
const ChoseLine = ({ chose }: { chose: Chose | undefined }) =>
  chose && (
    <p className="dim chose" id={chose.id}>
      {chose.words}
    </p>
  );

/** One task in words of the agent. Opens to all that has to be done. */
function PlanTask({ title, text, files, look, sub, beside, note, chose }: { title: string; text: string; files: Attachment[] | undefined; look: Look; sub: string; /** Who does it, to change. */ beside?: ReactNode; note?: string | null; chose?: Chose | undefined }) {
  const [isOpen, setOpen] = useState(false);
  return (
    <li className="planrow">
      <button type="button" className="task" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>
        <AgentMark {...look} />
        <span>
          <b>{title}</b>
          <small>{sub}</small>
        </span>
        {!beside && <Icon name="chevron_right" />}
      </button>
      {beside}
      {note && <NoteLine note={note} />}
      <ChoseLine chose={chose} />
      {isOpen && <p className="dim">{withNames(text)}</p>}
      {isOpen && <FileButtons files={files} />}
    </li>
  );
}

/** One line, that opens to what was agreed. */
function Approved({ item }: { item: TeamItem }) {
  const [isOpen, setOpen] = useState(false);
  const agents = useEngine((state) => state.agents);
  const ofChat = useEngine((state) => state.chats.get(item.chatId)?.chat.agentId);
  // What was chosen is with the workers. Of an earlier team only the proposal is left.
  const { came, there, old } = useMade((state) => {
    const lead = state.chats.get(item.chatId);
    // Who was in the team already and got a task with this card.
    const teamId = lead?.items.findLast((one) => one.kind === 'team' && !one.isMore && one.number < item.number)?.id;
    const old = (lead?.team?.workers ?? []).flatMap(({ chat }, index, all) =>
      item.isMore && chat.lead?.itemId === teamId && !item.workers.some(({ name }) => name === chat.title)
        ? [{ name: chat.title, specialistId: chat.lead!.specialistId, isReviewer: chat.lead!.isReviewer, agentId: chat.agentId, modelId: chat.modelId, effortId: chat.effortId, index: all.slice(0, index).filter((one) => one.chat.lead?.itemId === teamId).length }]
        : [],
    );
    return { came: lead ? [...broughtBy(lead, item)].map(([key, { chat }]) => ({ ...chat.lead!, key, name: chat.title, agentId: chat.agentId, modelId: chat.modelId, effortId: chat.effortId })) : [], there: peopleBefore(lead, item), old };
  });
  const team = came.length ? came : item.workers.map((one) => ({ ...one, key: one.name }));
  const reviewers = team.filter(({ isReviewer }) => isReviewer);
  const row = (worker: string, why: string | undefined) => {
    const index = item.workers.findIndex(({ name }) => name === worker);
    if (index < 0) {
      const one = old.find(({ name }) => name === worker);
      return {
        look: lookOf(one ?? { name: worker, isReviewer: false }, one?.index ?? 0),
        sub: `${[worker, why].filter(Boolean).join(': ')}${one ? ` · ${withWhat(agents, one, ofChat)}` : ''}`,
        chose: undefined,
      };
    }
    const now = team.find(({ key }) => key === worker) ?? item.workers[index]!;
    const isAsProposed = now.specialistId === item.workers[index]!.specialistId;
    // Only of what the member began with and still has.
    const fit = fitOf(item.workers[index]!, now);
    return {
      look: lookOf(now, there + index),
      sub: `${[now.name, isAsProposed && why].filter(Boolean).join(': ')} · ${withWhat(agents, now, ofChat)}`,
      chose: fit && { words: fitWords(agents, now, fit, 'gave') },
    };
  };
  const what = item.isByItself ? 'Started by itself' : item.isMore ? 'You added to the team' : 'You approved the plan';
  const mode = approvedMode(item);
  const others = mode ? otherSentences(mode, item.workers.flatMap(({ name, otherMode }) => (otherMode ? [{ name, ...otherMode }] : []))) : [];
  return (
    <Entering as="div" kind="rise" className="msg" id={`${item.id}-answer`}>
      <button type="button" className="fold" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>
        <Icon name="chevron_right" />
        <span>
          {what}: {plural(item.tasks.length + reviewers.length, 'task')}, {plural(team.length, 'agent')}
          {isWider(mode) && `, ${ASKS[mode].name}`}
        </span>
      </button>
      {isOpen && (
        <div className="fold-body">
          <p className="dim">{withNames(item.note)}</p>
          {others.length > 0 && <p className="dim">{others.join(' ')}</p>}
          <ol className="tasks">
            {item.tasks.map(({ title, text, worker, why, files }, index) => {
              const { chose, ...shown } = row(worker, why);
              const isAgain = item.tasks.findIndex((one) => one.worker === worker) < index;
              return <PlanTask key={title} title={title} text={text} files={files} {...shown} chose={isAgain ? undefined : chose} />;
            })}
            {reviewers.map(({ key, agentId }) => {
              const { look, sub, chose } = row(key, item.workers.find(({ name }) => name === key)?.why ?? whyReviewer(agentId, team.filter(({ isReviewer }) => !isReviewer)));
              return (
                <li key={key} className="planrow">
                  <div className="task still">
                    <AgentMark {...look} />
                    <span>
                      <b>{REVIEW}</b>
                      <small>{sub}</small>
                    </span>
                  </div>
                  <ChoseLine chose={chose} />
                </li>
              );
            })}
          </ol>
        </div>
      )}
    </Entering>
  );
}
