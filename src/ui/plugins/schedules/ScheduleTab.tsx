import { useAway } from '../../components/Waits.tsx';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { TabProps } from '../../../plugin-api/index.ts';
import { FULL_ACCESS, type Run, type Schedule } from '../../../plugins/schedules/contract.ts';
import { ProblemError, repositoriesOf, toProblem, type Problem } from '../../../protocol/index.ts';
import { openChat } from '../../chat/actions.ts';
import { agentItems, Chip, effortItems, modelItems } from '../../chat/Composer.tsx';
import { effortName } from '../../chat/models.ts';
import { limitChoices, limitItems, limitName, whyNoLimit } from '../../chat/limit.ts';
import { MODE_ICONS, modeItems, modesFor } from '../../chat/modes.ts';
import { Notice } from '../../chat/Notice.tsx';
import { runStatus } from '../../chat/runs.ts';
import { engineState, useEngine } from '../../client.ts';
import { AskFull } from '../../components/AskFull.tsx';
import { Field } from '../../components/Field.tsx';
import { Icon } from '../../components/Icon.tsx';
import { Switch } from '../../components/Switch.tsx';
import { drawNow, focusInside, focusTab } from '../../lib/focus.ts';
import { ownProjects, placed, placeOf } from '../../lib/places.ts';
import { useProblem } from '../../lib/problems.ts';
import { cx, shortName, when as whenWas } from '../../lib/text.ts';
import { openMenu } from '../../shell/state.ts';
import { Refused, Slow } from '../Refused.tsx';
import { carefulMode, hasAgreed, isSame, readDraft, whenProblem, whyNoCopy, withAgent, writtenOf, type Draft, type Written } from './draft.ts';
import { link, list, removeSchedule, runs } from './schedules.ts';
import { WhenField } from './WhenField.tsx';
import { atMoment, meantFor, nameOf } from './words.ts';
import { theComputer } from '../../lib/here.ts';

export function ScheduleTab({ about, kept, keep }: TabProps) {
  const { value, state } = list.use({});
  const schedule = value?.schedules.find(({ id }) => id === about);
  if (schedule) return <Page schedule={schedule} kept={kept} keep={keep} />;
  if (value)
    return (
      <div className="empty" role="status">
        <h2>This schedule is not there any more</h2>
      </div>
    );
  return state?.is === 'refused' ? <Refused problem={state.problem} /> : <Slow text="Looking for this schedule…" />;
}

const NO_TEXT: Problem = { code: 'invalid', message: 'First say what to do.', fix: null };

function Page({ schedule, kept, keep }: { schedule: Schedule } & Pick<TabProps, 'kept' | 'keep'>) {
  const away = useAway();
  const { id: scheduleId, isOn } = schedule;
  const [draft, setDraft] = useState<Draft | null>(() => readDraft(kept, schedule));
  /** Of the switch, which is at the top, and of the buttons below the form. */
  const [turnProblem, setTurnProblem] = useProblem();
  const [formProblem, setFormProblem] = useProblem();
  const [isBusy, setBusy] = useState(false);
  const text = useRef<HTMLTextAreaElement>(null);
  const runButton = useRef<HTMLButtonElement>(null);
  const now = draft?.written ?? writtenOf(schedule);

  const put = (next: Draft | null) => {
    setDraft(next);
    keep(next ?? undefined);
  };
  const change = (part: Partial<Written>, agreesToFull = draft?.agreesToFull ?? false) => {
    const written = { ...now, ...part };
    put(isSame(written, writtenOf(schedule)) ? null : { written, agreesToFull });
    setFormProblem(null);
    setTurnProblem(null);
  };

  const attempt = async (tell: (problem: Problem | null) => void, work: () => Promise<void>) => {
    if (isBusy) return;
    setBusy(true);
    tell(null);
    try {
      await work();
    } catch (error) {
      tell(toProblem(error));
    }
    setBusy(false);
  };
  const saveDraft = async () => {
    if (!draft) return;
    const wrong = whenProblem(now.when);
    if (wrong) throw new ProblemError('invalid', wrong);
    await link.call('save', { scheduleId, ...now, ...(draft.agreesToFull && { agreesToFull: true }) });
    put(null);
  };
  /** An empty text can be saved while it is off, but not run. */
  const hasText = (tell: (problem: Problem | null) => void) => {
    if (now.text.trim()) return true;
    tell(NO_TEXT);
    text.current!.focus();
    return false;
  };

  const save = (event: FormEvent) => {
    event.preventDefault();
    if (!draft || (isOn && !hasText(setFormProblem))) return;
    void attempt(setFormProblem, async () => {
      await saveDraft();
      drawNow(); // Save went away. What it offers now is next to where it was.
      (runButton.current ?? text.current)?.focus();
    });
  };
  /** What was typed counts too, or it would run something else than what is on the screen. */
  const turn = (next: boolean) => {
    if (next && !hasText(setTurnProblem)) return;
    void attempt(setTurnProblem, async () => {
      if (next) await saveDraft();
      await link.call('turn', { scheduleId, isOn: next });
    });
  };
  const runNow = () =>
    void attempt(setFormProblem, async () => {
      const { chatId } = await link.call('runNow', { scheduleId });
      focusInside(openChat(chatId).id);
    });

  return (
    <div className="scroll" tabIndex={0} role="region" aria-label={nameOf(now)}>
      <form className="col page schedule" onSubmit={save}>
        <div className="pagehead">
          <h2>{nameOf(now)}</h2>
          <Switch isOn={isOn} label="On" onChange={turn} />
        </div>
        <Now schedule={schedule} />
        {turnProblem && <Notice problem={turnProblem} />}
        <Field label="Name">
          <input className="input" data-first aria-label="Name" placeholder="Short name" maxLength={200} value={now.name} onChange={(event) => change({ name: event.target.value })} />
        </Field>
        <Field label="What to do">
          <textarea ref={text} className="input" rows={3} aria-label="What to do" placeholder="Write it as you would in a chat" value={now.text} onChange={(event) => change({ text: event.target.value })} />
        </Field>
        <Field label="When">
          <WhenField when={now.when} onChange={(when) => change({ when })} />
        </Field>
        <With schedule={schedule} now={now} change={change} />
        {formProblem && <Notice problem={formProblem} />}
        <div className="row">
          {draft ? (
            <>
              <button className="filled" aria-disabled={isBusy || undefined}>
                Save
              </button>
              <button
                type="button"
                className="text"
                onClick={() => {
                  put(null);
                  setFormProblem(null);
                  drawNow();
                  (runButton.current ?? text.current)?.focus();
                }}
              >
                Discard changes
              </button>
            </>
          ) : (
            now.text.trim() && (
              <>
                <button ref={runButton} type="button" className="tonal" aria-disabled={isBusy || away || undefined} onClick={() => !away && void runNow()}>
                  <Icon name="play_arrow" />
                  Run now
                </button>
                {!schedule.lastRun && <span className="dim">Try it while you are here, so that you can answer what it asks.</span>}
              </>
            )
          )}
        </div>
        <Runs scheduleId={scheduleId} />
        <KeepsGoing />
        <div className="row">
          <button type="button" className="text" onClick={() => void removeSchedule(schedule, focusTab)}>
            <Icon name="delete" />
            Delete schedule
          </button>
        </div>
      </form>
    </div>
  );
}

/** Whether it runs, and what holds it up. */
function Now({ schedule: { projectId, isOn, next, due, offBecause } }: { schedule: Schedule }) {
  const hasProject = useEngine((state) => state.projects.some(({ id }) => id === projectId));
  if (!isOn) return offBecause ? <Notice problem={{ code: 'invalid', message: `Puffin turned it off. ${offBecause}`, fix: `Choose another ${hasProject ? 'time' : 'project'}, and turn it on again.` }} /> : <p className="dim">Off. It will not run.</p>;
  if (!due) return <p className="dim">{next ? `It runs next ${atMoment(next)}.` : 'It has no next time.'}</p>;
  const { waits } = due;
  const meant = `Meant for ${due.meantFor.slice(11)}.`;
  if (waits.kind === 'problem') return <Notice problem={{ ...waits.problem, fix: [waits.problem.fix, `${meant} It starts by itself when this is solved.`].filter(Boolean).join(' ') }} />;
  if (waits.kind === 'soon') return <p className="dim">{meant} It starts in a moment.</p>;
  return (
    <div className={cx('row', !waits.isAsking && 'dim')} role="status">
      <span>
        {meant} {waits.isAsking ? 'The last run waits for you, and this one starts after it.' : 'The last run is still working, and this one starts after it.'}
      </span>
      <button type="button" className="text" onClick={() => openChat(waits.chatId)}>
        Open the last run
      </button>
    </div>
  );
}

type Change = (part: Partial<Written>, agreesToFull?: boolean) => void;

/** Where it works, with what, and how much it may do. */
function With({ schedule, now, change }: { schedule: Schedule; now: Written; change: Change }) {
  const agents = useEngine((state) => state.agents);
  const projects = useEngine((state) => state.projects);
  const repositories = useEngine((state) => state.repositories);
  const [asksForFull, setAsksForFull] = useState<string | null>(null);
  const modeChip = useRef<HTMLSpanElement>(null);
  const all = placed(ownProjects(projects), repositories);
  const project = projects.find(({ id }) => id === now.projectId);
  const nameWithPlace = ({ id, name }: { id: string; name: string }) => [name, placeOf({ id, name }, all)].filter(Boolean).join(', ');
  const agent = agents.find(({ id }) => id === now.agentId);
  const model = agent?.models.find(({ id }) => id === now.modelId);
  const modes = agent ? modesFor(agent, now.modelId) : [];
  const mode = modes.find(({ id }) => id === now.modeId);
  const noLimit = whyNoLimit(model);
  const hasSandbox = project !== undefined && repositoriesOf({ repositories }, project).some(({ sandbox }) => sandbox);
  const canAuto = modes.some(({ kind, cannot }) => kind === 'auto' && !cannot);
  // Auto asks nothing of Puffin’s own before a push, and with the safeguards only while that one is on.
  const asksPush = useEngine((state) => state.safeguards.find(({ id }) => id === 'push')?.isOn ?? true);
  const mayPush = mode?.kind === 'full' || mode?.kind === 'auto' || (mode?.kind === 'guarded' && !asksPush);

  const chooseAgent = (part: Partial<Pick<Written, 'agentId' | 'modelId'>>) => {
    setAsksForFull(null);
    change(withAgent(now, engineState(), part), false);
  };
  const chooseProject = (projectId: string) => {
    const isFull = mode?.kind === 'full' && !hasAgreed(writtenOf(schedule), { ...now, projectId }, now.modeId);
    const careful = isFull && agent ? carefulMode(agent, now.modelId) : null;
    change({ projectId, ...(careful && { modeId: careful }) }, false);
    setAsksForFull(careful && now.modeId);
  };
  const closeAsk = () => {
    setAsksForFull(null);
    drawNow();
    modeChip.current?.querySelector('button')?.focus();
  };

  return (
    <>
      <Field label="Project">
        <Chip icon="folder" label={`Project: ${project ? nameWithPlace(project) : 'not there any more'}`} onOpen={(anchor) => openMenu(anchor, 'Project', all.map((one) => ({ text: nameWithPlace(one), sub: whyNoCopy({ repositories }, projects.find(({ id }) => id === one.id)!) ?? one.folder, checked: one.id === now.projectId, run: () => one.id !== now.projectId && chooseProject(one.id) })))}>
          {project ? nameWithPlace(project) : 'Choose a project'}
        </Chip>
      </Field>
      <Field label="Agent">
        <div className="row">
          <Chip label={`Agent: ${agent?.name ?? 'not there'}`} onOpen={(anchor) => openMenu(anchor, 'Agent', agentItems(now.agentId, (agentId) => agentId !== now.agentId && chooseAgent({ agentId })))}>
            {agent?.name ?? 'Choose an agent'}
          </Chip>
          {agent && (
            <Chip label={`Model: ${model?.name ?? 'not there any more'}`} onOpen={(anchor) => openMenu(anchor, 'Model', modelItems(anchor, agent, now.modelId, (modelId) => chooseAgent({ modelId })))}>
              {model ? shortName(model.name) : 'Choose a model'}
            </Chip>
          )}
          {agent && model && model.efforts.length > 0 && (
            <Chip label={`Effort: ${effortName(agent, model.id, now.effortId)}`} onOpen={(anchor) => openMenu(anchor, 'Effort', effortItems(agent, model.id, now.effortId, (effortId) => change({ effortId })))}>
              {effortName(agent, model.id, now.effortId)}
            </Chip>
          )}
        </div>
        {agent?.problem && <Notice problem={agent.problem} />}
      </Field>
      {agent && (
        <Field label="Mode">
          <span ref={modeChip}>
            <Chip
              icon={mode && MODE_ICONS[mode.kind]}
              className={cx('mode', mode?.kind === 'full' && 'full')}
              label={`Mode: ${mode?.name ?? 'not there any more'}`}
              onOpen={(anchor) =>
                openMenu(
                  anchor,
                  'Mode',
                  modeItems(modes, now.modeId, ({ id, kind }) => {
                    if (kind === 'full' && id !== now.modeId && !hasAgreed(writtenOf(schedule), now, id)) return setAsksForFull(id);
                    setAsksForFull(null);
                    change({ modeId: id });
                  }),
                )
              }
            >
              {mode?.name ?? 'Choose a mode'}
            </Chip>
          </span>
          {asksForFull ? (
            <AskFull
              text={FULL_ACCESS}
              onYes={() => {
                change({ modeId: asksForFull }, true);
                closeAsk();
              }}
              onNo={closeAsk}
            />
          ) : (
            <WillWait kind={mode?.kind} hasSandbox={hasSandbox} canAuto={canAuto} />
          )}
        </Field>
      )}
      <Field label="Limit" hint={`Per run. Results wait for you. Nothing is accepted ${mayPush ? '' : 'or pushed '}by itself.`}>
        <Chip label={`Limit: ${noLimit ? 'No limit' : limitName(now.limit)}`} onOpen={(anchor) => openMenu(anchor, 'Limit', limitItems(limitChoices(noLimit ? null : now.limit, 0, noLimit), noLimit, (limit) => change({ limit })))}>
          {noLimit ? 'No limit' : limitName(now.limit)}
        </Chip>
      </Field>
    </>
  );
}

/** Said before, because at the time itself nobody is there to answer. */
function WillWait({ kind, hasSandbox, canAuto }: { kind: string | undefined; hasSandbox: boolean; canAuto: boolean }) {
  if (kind === 'ask') return <p className="dim">It will wait for you at its first change.</p>;
  if (kind === 'plan') return <p className="dim">It makes a plan, and then waits for you.</p>;
  if (kind === 'guarded') return <p className="dim">It will wait for you at the first thing that a safeguard is about.</p>;
  if (kind !== 'edits' || hasSandbox) return null;
  return <p className="dim">It will probably wait for you at its first command. With the sandbox on{canAuto && ', or in Auto'}, it can work on.</p>;
}

function Runs({ scheduleId }: { scheduleId: string }) {
  const { value } = runs.use({ scheduleId });
  return (
    <>
      <h3>Last runs</h3>
      {value?.runs.length === 0 && <p className="dim">It has not run yet.</p>}
      {value && value.runs.length > 0 && (
        <ul className="runs" aria-label="Last runs">
          {value.runs.map((run) => (
            <RunRow key={run.id} run={run} />
          ))}
        </ul>
      )}
    </>
  );
}

function RunRow({ run: { chatId, meantFor: at, startedAt } }: { run: Run }) {
  const status = useEngine((state) => {
    const chat = state.chats.get(chatId);
    return chat && runStatus(chat).text;
  });
  const needsUser = useEngine((state) => {
    const chat = state.chats.get(chatId);
    return chat !== undefined && runStatus(chat).state === 'needs-you';
  });
  const meant = meantFor(at, startedAt);
  const inside = (
    <>
      <span>
        {whenWas(startedAt)}
        {meant && <small className="dim"> {meant}</small>}
      </span>
      <span className={cx(needsUser && 'needed')}>{status ?? 'Chat removed'}</span>
    </>
  );
  return (
    <li>
      {status ? (
        <button type="button" className="rowbtn" onClick={() => openChat(chatId)}>
          {inside}
        </button>
      ) : (
        <div className="rowbtn dim">{inside}</div>
      )}
    </li>
  );
}

/** What does not run, said where the user counts on it. */
function KeepsGoing() {
  const [opens, setOpens] = useState<boolean | null>(null);
  const [isRefused, setRefused] = useState(false);
  useEffect(() => {
    let isGone = false;
    void window.puffin.opensAtLogin().then((is) => !isGone && setOpens(is));
    return () => {
      isGone = true;
    };
  }, []);
  const choose = async (next: boolean) => {
    const is = await window.puffin.setOpensAtLogin(next);
    setOpens(is);
    setRefused(is !== next);
  };
  return (
    <div className="keepsgoing">
      <p className="dim">Runs while {theComputer()} is on and awake. If it was asleep, the task runs once afterwards.</p>
      <p className="dim">After a restart, open Puffin first.</p>
      {opens !== null && (
        <div className="setting">
          <span>Open Puffin when I log in</span>
          <Switch isOn={opens} label="Open Puffin when I log in" onChange={(next) => void choose(next)} />
        </div>
      )}
      {isRefused && <p role="status">The system did not allow it. Look in System Settings, under Login Items.</p>}
    </div>
  );
}
