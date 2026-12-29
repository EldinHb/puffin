import { useState } from 'react';
import { progressOf, type TextItem } from '../../protocol/index.ts';
import { attempt } from '../chat/actions.ts';
import { MODE_ICONS } from '../chat/modes.ts';
import { Entering } from '../chat/Entering.tsx';
import { Markdown } from '../chat/markdown/Markdown.tsx';
import { Notice } from '../chat/Notice.tsx';
import { request, useEngine } from '../client.ts';
import { Icon } from '../components/Icon.tsx';
import { AgentMark } from '../components/Mark.tsx';
import { listed, plural, withNames } from '../lib/text.ts';
import { showSnack } from '../shell/state.ts';
import { AtLimit } from './AtLimit.tsx';
import { useMade } from './follow.ts';
import { rowOf, widerIn, type TaskRow } from './members.ts';
import { redBefore, proposalWaits } from './notes.ts';
import { openAgents, openTask } from './open.ts';
import { worksIn, type WiderMode } from './plan.ts';

/** How the team does, for as long as it is the last one of the chat. A line once it is done. */
export function AtWork({ chatId, itemId }: { chatId: string; itemId: string }) {
  const [isOpen, setOpen] = useState(false);
  const now = useMade((state) => {
    const lead = state.chats.get(chatId);
    if (!lead || lead.chat.team?.itemId !== itemId) return null;
    return { state: lead.chat.team.state, messages: lead.chat.team.messages, asks: widerIn(lead, state.agents), red: redBefore(lead, state.repositories), review: proposalWaits(lead), ...progressOf(lead), rows: (lead.team?.tasks ?? []).map((task) => rowOf(lead, task)) };
  });
  if (!now) return null;
  const { state, messages, asks, red, review, done, all, rows } = now;
  const list = <Tasks chatId={chatId} rows={rows} />;
  const talk = messages > 0 && (
    <button type="button" className="tonal" onClick={() => openAgents(chatId)}>
      <Icon name="groups" />
      Read what the agents say <span className="n">{messages}</span>
    </button>
  );
  if (state === 'done') {
    return (
      <Entering as="div" kind="rise" className="msg" id={`${itemId}-done`}>
        <button type="button" className="fold" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>
          <Icon name="chevron_right" />
          <span>The team finished {plural(all, 'task')}</span>
        </button>
        {isOpen && (
          <div className="fold-body">
            {list}
            {talk && <div className="row">{talk}</div>}
          </div>
        )}
      </Entering>
    );
  }
  return (
    <Entering as="section" kind="grow" className="card" id={`${itemId}-team`} label="The team" canFocus>
      <h3>
        {done} of {plural(all, 'task')} done
      </h3>
      <Progress done={done} all={all} isMoving={state === 'working'} />
      <HowMuch chatId={chatId} asks={asks} />
      {list}
      {red && <p className="dim">{red}</p>}
      {review && <p className="dim">{review}</p>}
      {talk && <div className="row">{talk}</div>}
    </Entering>
  );
}

/** What those do that are wider than Accept edits, for as long as the team is not done, and the way back. */
function HowMuch({ chatId, asks: { builders, wider } }: { chatId: string; asks: ReturnType<typeof widerIn> }) {
  if (!wider.length) return null;
  const letAsk = async (button: HTMLElement) => {
    const card = button.closest('section');
    let later: string[] = [];
    if (!(await attempt(chatId, async () => ({ later } = await request('letTeamAsk', { chatId }))))) return;
    showSnack(askedWords(wider.map((one) => one.name), later));
    card?.focus({ preventScroll: true }); // The button goes away.
  };
  return (
    <div className="howmuch">
      {(['full', 'auto'] satisfies WiderMode[]).map((mode) => {
        const names = wider.filter((one) => one.mode === mode).map((one) => one.name);
        return (
          names.length > 0 && (
            <p key={mode}>
              <Icon name={MODE_ICONS[mode]} />
              <span>{worksIn(mode, names.length === builders ? null : names)}</span>
            </p>
          )
        );
      })}
      <button type="button" className="tonal" onClick={(event) => void letAsk(event.currentTarget)}>
        Let them ask
      </button>
    </div>
  );
}

/** `later` are those for whom it counts only after the turn that runs now. */
function askedWords(wider: string[], later: string[]): string {
  if (!later.length) return 'From the next step on they work in Accept edits.';
  const [work, their] = later.length === 1 ? ['works', 'its'] : ['work', 'their'];
  if (later.length < wider.length) return `From the next step on they work in Accept edits, but ${listed(later)} only from ${their} next turn.`;
  return `${listed(later)} ${work} in Accept edits from ${their} next turn. Until then ${their} commands still run unasked.`;
}

const Progress = ({ done, all, isMoving }: { done: number; all: number; isMoving: boolean }) => (
  <div className={isMoving ? 'wave' : 'wave still'} role="progressbar" aria-label="Tasks done" aria-valuemin={0} aria-valuemax={all} aria-valuenow={done}>
    <i style={{ width: `${Math.max(6, (done / Math.max(1, all)) * 100)}%` }} />
  </div>
);

const Tasks = ({ chatId, rows }: { chatId: string; rows: TaskRow[] }) => (
  <ul className="tasks">
    {rows.map(({ id, title, worker, look, status, isDone, asks, limit }) => (
      <li key={id}>
        <button type="button" className="task" data-task={id} onClick={() => openTask(chatId, id)}>
          <AgentMark {...look} isWorking={status.state === 'working'} />
          <span>
            <b>{title}</b>
            <small>
              {worker} · {asks || limit || status.state === 'failed' ? <b>{status.text}</b> : status.text}
            </small>
          </span>
          {isDone && <Icon name="check" className="good" />}
        </button>
        {limit && <AtLimit chatId={chatId} taskId={id} limit={limit} />}
      </li>
    ))}
  </ul>
);

/** What began a turn of the lead: words of its team, and not of the user. */
export function FromTeam({ item }: { item: TextItem }) {
  const [isOpen, setOpen] = useState(false);
  return (
    <Entering as="div" kind="rise" className="msg" id={item.id}>
      <button type="button" className="fold" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>
        <Icon name="chevron_right" />
        <span>Your agent heard from the team</span>
      </button>
      {isOpen && (
        <div className="fold-body heard">
          <Markdown text={withNames(item.text)} isStreaming={false} />
        </div>
      )}
    </Entering>
  );
}

/** At the end of the chat when the team stopped and nothing else says so. */
export function TeamStopped({ chatId }: { chatId: string }) {
  const team = useEngine((state) => state.chats.get(chatId)?.chat.team);
  if (!team) return null;
  return (
    <Entering as="div" kind="rise" className="msg" id={`${team.itemId}-stopped-${team.messages}`}>
      {team.problem ? (
        <Notice problem={team.problem} />
      ) : (
        <p className="dim">
          <Icon name="pause_circle" /> The team stopped.
        </p>
      )}
      <button type="button" className="tonal" onClick={() => void attempt(chatId, () => request('continueChat', { chatId }))}>
        Continue
      </button>
    </Entering>
  );
}
