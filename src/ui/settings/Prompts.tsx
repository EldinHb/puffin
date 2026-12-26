import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { toProblem, type Prompt } from '../../protocol/index.ts';
import { Notice } from '../chat/Notice.tsx';
import { promptsOfPlugins } from '../chat/prompts.ts';
import { request, useEngine } from '../client.ts';
import { Icon } from '../components/Icon.tsx';
import { ownProjects, placed, placeOf } from '../lib/places.ts';
import { useProblem } from '../lib/problems.ts';
import { openMenu, showSnack } from '../shell/state.ts';

const NEW = 'new';

/** Texts that the user keeps to use again, from the palette. */
export function Prompts() {
  const prompts = useEngine((state) => state.prompts);
  const plugins = useEngine((state) => state.plugins);
  const ofPlugins = promptsOfPlugins(plugins);
  const page = useRef<HTMLDivElement>(null);
  const closed = useRef<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  const close = (id: string) => {
    setOpenId(null);
    closed.current = id;
  };
  // The form went away, so the focus goes to the button that opened it.
  useLayoutEffect(() => {
    if (openId !== null || closed.current === null) return;
    page.current!.querySelector<HTMLElement>(`[data-opens="${CSS.escape(closed.current)}"]`)?.focus();
    closed.current = null;
  }, [openId]);
  const remove = async (prompt: Prompt) => {
    try {
      await request('removePrompt', { id: prompt.id });
      showSnack(`Removed “${prompt.name}”`, { name: `Bring back “${prompt.name}”`, run: () => void save(prompt).catch((error: unknown) => showSnack(toProblem(error).message)) });
      page.current?.focus({ preventScroll: true }); // The button goes away.
    } catch (error) {
      showSnack(toProblem(error).message);
    }
  };

  return (
    <div ref={page} className="prompts" tabIndex={-1}>
      <h2>Prompts</h2>
      <p className="dim">Texts to use again. Find one by its name with Command K. It goes in the reply box, and you send it.</p>
      {prompts.length > 0 && (
        <ul>
          {prompts.map((prompt) =>
            openId === prompt.id ? (
              <li key={prompt.id}>
                <PromptForm prompt={prompt} onClose={() => close(prompt.id)} />
              </li>
            ) : (
              <PromptRow key={prompt.id} prompt={prompt} onEdit={() => setOpenId(prompt.id)} onRemove={() => void remove(prompt)} />
            ),
          )}
        </ul>
      )}
      {openId === NEW ? (
        <PromptForm onClose={() => close(NEW)} />
      ) : (
        <button type="button" className="tonal" data-opens={NEW} onClick={() => setOpenId(NEW)}>
          <Icon name="add" />
          New prompt
        </button>
      )}
      {ofPlugins.length > 0 && (
        <>
          <h3>From plugins</h3>
          <ul>
            {ofPlugins.map(({ id, name, text, plugin }) => (
              <li key={id} className="prompt whole">
                <div>
                  <b dir="auto">{name}</b>
                  <small>{text}</small>
                  <small className="dim">From the plugin {plugin}</small>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

const save = ({ id, name, text, projectId }: Omit<Prompt, 'id'> & { id?: string | undefined }) => request('savePrompt', { ...(id && { id }), name, text, projectId });

function useProjects() {
  const projects = useEngine((state) => state.projects);
  const repositories = useEngine((state) => state.repositories);
  const all = placed(ownProjects(projects), repositories);
  return all.map((project) => ({ id: project.id, name: [project.name, placeOf(project, all)].filter(Boolean).join(', ') }));
}

function PromptRow({ prompt: { id, name, text, projectId }, onEdit, onRemove }: { prompt: Prompt; onEdit: () => void; onRemove: () => void }) {
  const project = useProjects().find((one) => one.id === projectId);
  return (
    <li className="prompt" aria-labelledby={`prompt-${id}`}>
      <div>
        <b id={`prompt-${id}`}>{name}</b>
        <small>{text}</small>
        {project && <small className="dim">Only in {project.name}</small>}
      </div>
      <div className="row">
        <button type="button" className="text" data-opens={id} aria-describedby={`prompt-${id}`} onClick={onEdit}>
          Edit
        </button>
        <button type="button" className="text" aria-describedby={`prompt-${id}`} onClick={onRemove}>
          Remove
        </button>
      </div>
    </li>
  );
}

function PromptForm({ prompt, onClose }: { prompt?: Prompt; onClose: () => void }) {
  const projects = useProjects();
  const first = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(prompt?.name ?? '');
  const [text, setText] = useState(prompt?.text ?? '');
  const [projectId, setProjectId] = useState(prompt?.projectId ?? null);
  const [problem, setProblem] = useProblem();
  const [isSaving, setSaving] = useState(false);
  useEffect(() => first.current?.focus(), []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (isSaving) return;
    if (!name.trim() || !text.trim()) {
      setProblem({ code: 'invalid', message: name.trim() ? 'The prompt has no text yet.' : 'The prompt has no name yet.', fix: null });
      return;
    }
    setSaving(true);
    try {
      await save({ id: prompt?.id, name: name.trim(), text: text.trim(), projectId });
      onClose();
    } catch (error) {
      setProblem(toProblem(error));
      setSaving(false);
    }
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
    // What was typed is not thrown away by a slip.
    if (name === (prompt?.name ?? '') && text === (prompt?.text ?? '')) onClose();
  };
  const everywhere = 'All projects';
  const place = projects.find(({ id }) => id === projectId)?.name ?? everywhere;
  return (
    <form className="promptform" aria-label={prompt ? `Edit ${prompt.name}` : 'New prompt'} onSubmit={(event) => void submit(event)} onKeyDown={onKeyDown}>
      <label>
        <span>Name</span>
        <input ref={first} className="input" maxLength={100} value={name} onChange={(event) => setName(event.target.value)} />
      </label>
      <label>
        <span>Text</span>
        <textarea className="input" rows={5} value={text} onChange={(event) => setText(event.target.value)} />
      </label>
      {problem && <Notice problem={problem} />}
      <div className="row">
        {projects.length > 0 && (
          <button
            type="button"
            className="chip"
            aria-haspopup="menu"
            aria-label={`Offered in: ${place}`}
            onClick={(event) =>
              openMenu(event.currentTarget, 'Offered in', [
                { text: everywhere, checked: projectId === null, run: () => setProjectId(null) },
                ...projects.map((one) => ({ text: one.name, checked: one.id === projectId, run: () => setProjectId(one.id) })),
              ])
            }
          >
            <Icon name="folder" />
            <span>{place}</span>
            <Icon name="keyboard_arrow_down" />
          </button>
        )}
        <span className="grow" />
        <button type="button" className="text" onClick={onClose}>
          Cancel
        </button>
        <button className="filled">Save</button>
      </div>
    </form>
  );
}
