import { LOCAL } from '../components/Waits.tsx';
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { ANOTHER, insteadOf, LIKE_CHAT, onlineWords, SPECIALIST_SIZES, specialistProblem, Strength, toProblem, uniqueName, WHEN_SPECIALISTS, WITH_SPECIALISTS, type Method, type Params, type Specialist, type SpecialistDraft } from '../../protocol/index.ts';
import { Chip } from '../chat/Composer.tsx';
import { Notice } from '../chat/Notice.tsx';
import { request, useEngine } from '../client.ts';
import { Icon } from '../components/Icon.tsx';
import { AgentMark } from '../components/Mark.tsx';
import { Switch } from '../components/Switch.tsx';
import { inWords, useProblem } from '../lib/problems.ts';
import { cx } from '../lib/text.ts';
import { useProjectNames } from '../lib/project-names.ts';
import { openMenu, say, showSnack, type MenuItem } from '../shell/state.ts';
import { askItems, MODE_ICONS } from '../chat/modes.ts';
import { AskFull } from '../components/AskFull.tsx';
import { ASKS, fullWords, nobodyHas, type TeamMode } from '../team/plan.ts';
import { aboutOf, agentName, draftOf, EMPTY, effortName, effortsFor, lookOfSpecialist, modelName, withAgentOf } from '../team/specialists.ts';

const NEW = 'new';

/** A form that is open: for one that is there, by its id, or for a new one. */
interface Open {
  key: string;
  id: string | null;
  draft: SpecialistDraft;
}

const save = (id: string | null, specialist: SpecialistDraft) => request('saveSpecialist', { ...(id && { id }), specialist });

/** For what has no form to say it in. */
async function tell<M extends Method>(method: M, params: Params<M>): Promise<boolean> {
  try {
    await request(method, params);
    return true;
  } catch (error) {
    showSnack(inWords(toProblem(error)));
    return false;
  }
}

/** Agents that are good at one thing, and when the agent of a chat asks them. */
export function Specialists() {
  const all = useEngine((state) => state.specialists);
  const page = useRef<HTMLDivElement>(null);
  const closed = useRef<string | null>(null);
  const count = useRef(0);
  const [open, setOpen] = useState<Open[]>([]);
  const own = all.filter(({ plugin }) => !plugin);
  const ofPlugins = all.filter(({ plugin }) => plugin);
  const isNew = open.some(({ id }) => id === null);

  const begin = (draft: SpecialistDraft) => setOpen((now) => [...now, { key: `${NEW}-${count.current++}`, id: null, draft }]);
  const close = (one: Open) => {
    setOpen((now) => now.filter(({ key }) => key !== one.key));
    closed.current = one.id ?? NEW;
  };
  // The form went away, so the focus goes to the button that opened it.
  useLayoutEffect(() => {
    if (closed.current === null) return;
    page.current!.querySelector<HTMLElement>(`[data-opens="${CSS.escape(closed.current)}"]`)?.focus();
    closed.current = null;
  }, [open]);

  const copy = (draft: SpecialistDraft) => begin({ ...draft, name: uniqueName(draft.name.trim(), all.map(({ name }) => name)) });
  const takeBack = (one: Specialist) => () => void tell('saveSpecialist', { id: one.id, specialist: draftOf(one) });
  const remove = async (form: Open, one: Specialist) => {
    if (!(await tell('removeSpecialist', { id: one.id }))) return;
    setOpen((now) => now.filter(({ key }) => key !== form.key));
    showSnack(`Removed “${one.name}”`, { name: `Bring back “${one.name}”`, run: takeBack(one) });
    page.current?.focus({ preventScroll: true }); // The button goes away.
  };
  const reset = async (form: Open, one: Specialist) => {
    if (!(await tell('resetSpecialist', { id: one.id }))) return;
    close(form);
    showSnack(`${one.name} is as Puffin made it`, { name: `Bring back your changes to “${one.name}”`, run: takeBack(one) });
  };

  return (
    <div ref={page} className="prompts" tabIndex={-1}>
      <h2>Specialists</h2>
      <p className="dim">Agents that are good at one thing. Your agent brings them in when that helps, and stays the only one that speaks to you. The model and effort are where each one starts. For a task your agent can choose others, but more than this only in a plan that you approve.</p>
      <When />
      {all.length > 0 && !all.some(({ isOn }) => isOn) && (
        <p className="dim">
          <Icon name="error" /> Your agent has nobody to bring in, so it works alone.
        </p>
      )}
      <ul>
        {own.map((one) => {
          const form = open.find(({ id }) => id === one.id);
          if (!form) return <Row key={one.id} one={one} onEdit={() => setOpen((now) => [...now, { key: one.id, id: one.id, draft: draftOf(one) }])} />;
          return (
            <li key={one.id}>
              <Form
                form={form}
                all={all}
                onClose={() => close(form)}
                onCopy={(draft) => {
                  setOpen((now) => now.filter(({ key }) => key !== form.key));
                  copy(draft);
                }}
                onReset={one.isChanged ? () => void reset(form, one) : undefined}
                onRemove={one.from === 'user' ? () => void remove(form, one) : undefined}
              />
            </li>
          );
        })}
      </ul>
      {open.filter(({ id }) => id === null).map((form) => (
        <Form key={form.key} form={form} all={all} onClose={() => close(form)} />
      ))}
      {!isNew && (
        <button type="button" className="tonal" data-opens={NEW} onClick={() => begin(EMPTY)}>
          <Icon name="add" />
          New specialist
        </button>
      )}
      {ofPlugins.length > 0 && (
        <>
          <h3>From plugins</h3>
          <ul>
            {ofPlugins.map((one) => (
              <Row key={one.id} one={one} onCopy={() => copy(draftOf(one))} />
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function When() {
  const now = useEngine((state) => state.withSpecialists);
  const title = useId();
  return (
    <section className="when" aria-labelledby={title}>
      <b id={title}>{WHEN_SPECIALISTS}</b>
      <div className="seg" role="group" aria-labelledby={title}>
        {WITH_SPECIALISTS.map(({ id, name }) => (
          <button key={id} type="button" aria-pressed={id === now} onClick={() => void tell('setWithSpecialists', { withSpecialists: id })}>
            {name}
          </button>
        ))}
      </div>
      <p className="dim">
        {WITH_SPECIALISTS.find(({ id }) => id === now)!.about}
        {now === 'itself' ? ' There is no spending limit unless you set one for the chat.' : ' This is how new chats start.'}
      </p>
      {now === 'itself' && (
        <>
          <HowMuch />
          <p className="dim">This is how new chats start.</p>
        </>
      )}
    </section>
  );
}

/** How much a team asks that starts by itself in a new chat. */
function HowMuch() {
  const chosen = useEngine((state) => state.workersMode);
  const agents = useEngine((state) => state.agents);
  const [asksForFull, setAsksForFull] = useState(false);
  const own = useRef<HTMLDivElement>(null);
  const hint = useId();
  const now = chosen ?? 'edits';
  const set = async (workersMode: TeamMode) => {
    if (await tell('setWorkersMode', { workersMode, ...(workersMode === 'full' && { agreesToFull: true as const }) })) say(`How much they ask: ${ASKS[workersMode].name}`);
  };
  const pick = (mode: TeamMode) => {
    const asks = mode === 'full' && now !== 'full';
    setAsksForFull(asks);
    if (!asks) void set(mode);
  };
  const close = () => {
    setAsksForFull(false);
    own.current!.querySelector('button')!.focus();
  };
  return (
    <>
      <div className="labelled" ref={own}>
        <span aria-hidden>How much they ask</span>
        <Chip icon={MODE_ICONS[now]} className={cx(now === 'full' && 'full')} label={`How much they ask: ${ASKS[now].name}`} describedBy={hint} onOpen={(anchor) => openMenu(anchor, 'How much they ask', askItems(now, pick, (mode) => nobodyHas(agents, mode)))}>
          {ASKS[now].name}
        </Chip>
      </div>
      <p id={hint} className="dim">
        {ASKS[now].description}
        {chosen === 'edits' && ' Also in a chat in Ask.'}
        {!chosen && ' In a chat in Ask they ask too.'}
      </p>
      {asksForFull && (
        <AskFull
          text={fullWords({ where: 'a new chat' })}
          onYes={() => {
            void set('full');
            close();
          }}
          onNo={close}
        />
      )}
    </>
  );
}

/** One of a plugin has no Edit, and shows all its words: they are of others, and the switch says yes to them. */
function Row({ one, onEdit, onCopy }: { one: Specialist; onEdit?: () => void; onCopy?: () => void }) {
  const { id, name, line, text, plugin, isOn, isChanged, projectId } = one;
  const agents = useEngine((state) => state.agents);
  const project = useProjectNames().find((other) => other.id === projectId)?.name ?? 'a project that is gone';
  const instead = agents.length > 0 && insteadOf(one, agents);
  const label = useId();
  return (
    <li className={cx('prompt person', plugin && 'whole', !isOn && 'off')} aria-labelledby={label}>
      <AgentMark {...lookOfSpecialist(id, name)} />
      <div>
        <b id={label}>{name}</b>
        <small>{line}</small>
        {plugin && <small className="words">{text}</small>}
        <small className="dim">
          {aboutOf(agents, one)}
          {isChanged && ' · Changed by you'}
          {projectId !== null && ` · Only in ${project}`}
          {plugin && ` · From the plugin ${plugin.name}`}
        </small>
        {instead && <small>{instead}</small>}
        {plugin?.hasNewWords && <small>An update changed what it says, so it is off. Read it again before you turn it on.</small>}
      </div>
      <div className="row">
        {onEdit && (
          <button type="button" className="text" data-opens={id} aria-label={`Edit ${name}`} onClick={onEdit}>
            Edit
          </button>
        )}
        {onCopy && (
          <button type="button" className="text" aria-label={`Copy ${name}`} onClick={onCopy}>
            Copy
          </button>
        )}
        <Switch isOn={isOn} label={name} onChange={(isOn) => void tell('switchSpecialist', { id, isOn, ...(plugin && isOn && { version: plugin.version }) })} />
      </div>
    </li>
  );
}

const Labelled = ({ label, now, describedBy, onOpen }: { label: string; now: string; describedBy?: string | undefined; onOpen: (anchor: HTMLElement) => void }) => (
  <div className="labelled">
    <span aria-hidden>{label}</span>
    <Chip label={`${label}: ${now}`} describedBy={describedBy} onOpen={onOpen}>
      {now}
    </Chip>
  </div>
);

function Form({ form, all, onClose, onCopy, onReset, onRemove }: { form: Open; all: Specialist[]; onClose: () => void; onCopy?: (draft: SpecialistDraft) => void; onReset?: (() => void) | undefined; onRemove?: (() => void) | undefined }) {
  const { id, draft: first } = form;
  const agents = useEngine((state) => state.agents);
  const projects = useProjectNames();
  const start = useRef<HTMLInputElement>(null);
  const hint = useId();
  const keeps = useId();
  const [draft, setDraft] = useState(first);
  const [problem, setProblem] = useProblem();
  const [isSaving, setSaving] = useState(false);
  useEffect(() => start.current?.focus(), []);
  const set = (change: Partial<SpecialistDraft>) => setDraft((now) => ({ ...now, ...change }));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (isSaving) return;
    const wrong = specialistProblem(draft, all, projects, id);
    if (wrong) return setProblem({ code: 'invalid', message: wrong, fix: null });
    setSaving(true);
    try {
      await save(id, draft);
      onClose();
    } catch (error) {
      setProblem(toProblem(error));
      setSaving(false);
    }
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
    // What was changed is not thrown away by a slip.
    if ((Object.keys(first) as (keyof SpecialistDraft)[]).every((name) => first[name] === draft[name])) onClose();
  };

  const own = agents.find((one) => one.id === draft.agent);
  const efforts = effortsFor(agents, draft);
  const isExactModel = !Strength.options.some((one) => one === draft.model);
  const pickAgent = (anchor: HTMLElement) =>
    openMenu(anchor, 'Agent', [LIKE_CHAT, ANOTHER, ...agents.map((one) => one.id)].map((agent): MenuItem => ({
      text: agentName(agents, agent),
      sub: agents.find((one) => one.id === agent)?.problem?.message ?? null,
      checked: agent === draft.agent,
      cannot: agent === ANOTHER && draft.mayChange ? 'Only for one that does not change files' : null,
      run: () => setDraft((now) => withAgentOf(now, agent)),
    })));
  const pickModel = (anchor: HTMLElement) =>
    openMenu(anchor, 'Model', ['strong', 'everyday', ...(own?.models ?? []).map((one) => one.id)].map((model): MenuItem => ({ text: modelName(agents, { ...draft, model }), checked: model === draft.model, run: () => set({ model }) })));
  const pickEffort = (anchor: HTMLElement) =>
    openMenu(anchor, 'Effort', [null, ...efforts.map((one) => one.id)].map((effortId): MenuItem => ({ text: effortName(agents, { effortId }), checked: effortId === draft.effortId, run: () => set({ effortId }) })));
  const everywhere = 'All projects';
  const place = draft.projectId === null ? everywhere : (projects.find((one) => one.id === draft.projectId)?.name ?? 'A project that is gone');
  const pickProject = (anchor: HTMLElement) =>
    openMenu(anchor, 'Available in', [{ id: null, name: everywhere }, ...projects].map((one): MenuItem => ({ text: one.name, checked: one.id === draft.projectId, run: () => set({ projectId: one.id }) })));

  return (
    <form className="promptform specialist" aria-label={id ? `Edit ${first.name}` : 'New specialist'} onSubmit={(event) => void submit(event)} onKeyDown={onKeyDown}>
      <label>
        <span>Name</span>
        <input ref={start} className="input" maxLength={SPECIALIST_SIZES.name} value={draft.name} onChange={(event) => set({ name: event.target.value })} />
      </label>
      <div className="hinted">
        <label>
          <span>Good at</span>
          <input className="input" maxLength={SPECIALIST_SIZES.line} aria-describedby={hint} value={draft.line} onChange={(event) => set({ line: event.target.value })} />
        </label>
        <small id={hint} className="dim">
          Your agent chooses by this line.
        </small>
      </div>
      <label>
        <span>Instructions</span>
        <textarea className="input" rows={8} maxLength={SPECIALIST_SIZES.text} value={draft.text} onChange={(event) => set({ text: event.target.value })} />
      </label>
      <div className="setting">
        <span>
          May change files
          <small className="dim">{draft.mayChange ? 'In a copy of its own. You accept the work as always.' : 'It only reads, and says what it finds.'}</small>
        </span>
        <Switch isOn={draft.mayChange} label="May change files" onChange={(mayChange) => set({ mayChange })} />
      </div>
      <div className="row choices">
        <Labelled label="Agent" now={agentName(agents, draft.agent)} onOpen={pickAgent} />
        <Labelled label="Model" now={modelName(agents, draft)} describedBy={isExactModel ? keeps : undefined} onOpen={pickModel} />
        {(efforts.length > 0 || draft.effortId !== null) && <Labelled label="Effort" now={effortName(agents, draft)} onOpen={pickEffort} />}
        {(projects.length > 0 || draft.projectId !== null) && <Labelled label="Available in" now={place} onOpen={pickProject} />}
      </div>
      {isExactModel && (
        <p id={keeps} className="dim">
          Your agent keeps to this model. For a task it can only choose another effort.
        </p>
      )}
      {!draft.mayChange && own?.staysOnline && <p className="dim">{onlineWords(own)}</p>}
      {problem && <Notice problem={problem} />}
      <div className="row">
        {onCopy && (
          <button type="button" className="text" onClick={() => onCopy(draft)}>
            Copy
          </button>
        )}
        {onReset && (
          <button type="button" className="text" onClick={onReset}>
            Reset
          </button>
        )}
        {onRemove && (
          <button type="button" className="text" onClick={onRemove}>
            Remove
          </button>
        )}
        <span className="grow" />
        <button {...LOCAL} type="button" className="text" onClick={onClose}>
          Cancel
        </button>
        <button className="filled">Save</button>
      </div>
    </form>
  );
}
