import { useId, useState } from 'react';
import { progressOf, type TextItem } from '../../protocol/index.ts';
import { goingOn, goOn } from '../chat/actions.ts';
import { MODE_ICONS } from '../chat/modes.ts';
import { Entering } from '../chat/Entering.tsx';
import { Markdown } from '../chat/markdown/Markdown.tsx';
import { Notice } from '../chat/Notice.tsx';
import { useEngine } from '../client.ts';
import { Icon } from '../components/Icon.tsx';
import { AgentMark } from '../components/Mark.tsx';
import { cx, listed, plural, withNames } from '../lib/text.ts';
import { hadWords, laterFor, letAsk, pickTeamModes, howTheyAsk, teamModeIcon, undoLetAsk } from './asking.ts';
import { AtLimit } from './AtLimit.tsx';
import { useMade } from './follow.ts';
import { rowOf, widerIn, type TaskRow } from './members.ts';
import { redBefore, proposalWaits } from './notes.ts';
import { openAgents, openTask } from './open.ts';
import { ASKS, worksIn, type WiderMode, laterWords } from './plan.ts';
import { TeamFull } from './TeamFull.tsx';
import { useStore } from '../lib/store.ts';

/** How the team does, for as long as it is the last one of the chat. A line once it is done. */
export function AtWork({ chatId, itemId }: { chatId: string; itemId: string }) {
  const [isOpen, setOpen] = useState(false);
  const now = useMade((state) => {
    const lead = state.chats.get(chatId);
    if (!lead || lead.chat.team?.itemId !== itemId) return null;
    return { state: lead.chat.team.state, messages: lead.chat.team.messages, asks: widerIn(lead, state.agents), mode: howTheyAsk(lead, state.agents), red: redBefore(lead, state.repositories), review: proposalWaits(lead), ...progressOf(lead), rows: (lead.team?.tasks ?? []).map((task) => rowOf(lead, task)) };
  });
  if (!now) return null;
  const { state, messages, asks, mode, red, review, done, all, rows } = now;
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
      <HowMuch chatId={chatId} asks={asks} mode={mode} />
      {list}
      {red && <p className="dim">{red}</p>}
      {review && <p className="dim">{review}</p>}
      {talk && <div className="row">{talk}</div>}
    </Entering>
  );
}

/** How much they ask, for as long as the team is not done, and the ways to change it. */
function HowMuch({ chatId, asks: { builders, wider }, mode: { builders: all, kinds, others, before } }: { chatId: string; asks: ReturnType<typeof widerIn>; mode: ReturnType<typeof howTheyAsk> }) {
  const [hint, undoHint] = [useId(), useId()];
  const later = useStore(laterFor, (now) => now[chatId]);
  const stillLater = later && laterWords(later, all);
  if (!all.length) return null;
  const words = listed(kinds.map((one) => ASKS[one].name));
  const down = async (button: HTMLElement) => {
    const card = button.closest('section');
    if (await letAsk(chatId, wider.length)) card?.focus({ preventScroll: true }); // The button goes away.
  };
  const back = (button: HTMLElement) => {
    const chip = button.closest('section')!.querySelector<HTMLElement>('[data-asks]')!;
    const hadFull = before!.workers.some((one) => one.mode === 'full');
    if (!hadFull) chip.focus();
    undoLetAsk(chatId, 'card', button, hadFull, chip);
  };
  return (
    <div className="howmuch">
      <div className="howasks">
        <span>How much they ask</span>
        <button type="button" data-asks className={cx('chip', kinds.includes('full') && 'full')} aria-haspopup="menu" aria-label={`How much they ask: ${words}`} data-tip={kinds.length === 1 ? ASKS[kinds[0]!].description : 'Not the same for all of them. Choose one for all.'} onClick={(event) => pickTeamModes(chatId, event.currentTarget, 'card')}>
          <Icon name={teamModeIcon(kinds)} />
          <span>{words}</span>
          <Icon name="keyboard_arrow_down" />
        </button>
      </div>
      {(['full', 'auto', 'guarded'] satisfies WiderMode[]).map((one) => {
        const names = wider.filter((worker) => worker.mode === one).map((worker) => worker.name);
        return (
          names.length > 0 && (
            <p key={one}>
              <Icon name={MODE_ICONS[one]} />
              <span>{worksIn(one, names.length === builders ? null : names)}</span>
            </p>
          )
        );
      })}
      {others.length > 0 && <p className="dim">{others.join(' ')}</p>}
      {stillLater && <p className="dim">{stillLater}</p>}
      <TeamFull chatId={chatId} at="card" />
      {wider.length > 0 && (
        <>
          <p className="dim" id={hint}>
            “Let them ask” moves everyone in Auto, with Puffin’s safeguards or not, or in Full access to Accept edits. You can undo it.
          </p>
          <button type="button" className="tonal" aria-describedby={hint} data-tip="Everyone in Auto or Full access goes to Accept edits, also with safeguards" onClick={(event) => void down(event.currentTarget)}>
            Let them ask
          </button>
        </>
      )}
      {before && (
        <>
          <p className="dim" id={undoHint}>
            Before “Let them ask”, {hadWords(all, before.workers)}
          </p>
          <button type="button" className="tonal" aria-describedby={undoHint} data-tip="Each gets again what it had" onClick={(event) => back(event.currentTarget)}>
            Undo “Let them ask”
          </button>
        </>
      )}
    </div>
  );
}

const Progress = ({ done, all, isMoving }: { done: number; all: number; isMoving: boolean }) => (
  <div className={isMoving ? 'wave' : 'wave still'} role="progressbar" aria-label="Tasks done" aria-valuemin={0} aria-valuemax={all} aria-valuenow={done}>
    <i style={{ width: `${Math.max(6, (done / Math.max(1, all)) * 100)}%` }} />
  </div>
);

/** `hasTips`: where a title takes one line, the tip has all of it. */
export const Tasks = ({ chatId, rows, hasTips }: { chatId: string; rows: TaskRow[]; hasTips?: boolean }) => (
  <ul className="tasks">
    {rows.map(({ id, title, worker, look, status, isDone, asks, limit }) => (
      <li key={id}>
        <button type="button" className="task" data-task={id} data-tip={hasTips ? title : undefined} onClick={() => openTask(chatId, id)}>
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
export function TeamStopped({ chatId, toEnd }: { chatId: string; toEnd: () => void }) {
  const team = useEngine((state) => state.chats.get(chatId)?.chat.team);
  const isOnItsWay = useStore(goingOn, (all) => all.includes(chatId)) || undefined;
  if (!team) return null;
  const place = `${team.itemId}-stopped-${team.messages}`;
  return (
    <Entering as="div" kind="rise" className="msg" id={place}>
      {team.problem ? (
        <Notice problem={team.problem} />
      ) : (
        <p className="dim">
          <Icon name="pause_circle" /> The team stopped.
        </p>
      )}
      <div className="row" data-reach={place}>
        <button type="button" className="tonal" aria-disabled={isOnItsWay} onClick={() => void goOn(chatId, toEnd)}>
          Continue
        </button>
      </div>
    </Entering>
  );
}
