import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { toProblem, type Project, type Repository } from '../../protocol/index.ts';
import { pickRepository, withAccess } from '../chat/repositories.ts';
import { request, useEngine } from '../client.ts';
import { Icon } from '../components/Icon.tsx';
import { Switch } from '../components/Switch.tsx';
import type { IconName } from '../icons/icons.ts';
import { Words } from '../components/Words.tsx';
import { cx, listed } from '../lib/text.ts';
import { focusInside } from '../lib/focus.ts';
import { placeOf } from '../lib/places.ts';
import { useStore } from '../lib/store.ts';
import { activeTab } from '../panes/workspace.ts';
import { ProjectBrowser } from '../plugins/browser/ProjectBrowser.tsx';
import { removeProject } from '../shell/remove-project.ts';
import { showSnack } from '../shell/state.ts';
import { wantedPart } from './open.ts';

const attempt = async (work: Promise<unknown>) => {
  try {
    await work;
    return true;
  } catch (error) {
    const { message, fix } = toProblem(error);
    showSnack([message, fix].filter(Boolean).join(' '));
    return false;
  }
};

/** The projects of several repositories, and then what counts for each repository, wherever it is used. */
export function Projects() {
  const projects = useEngine((state) => state.projects);
  const all = useEngine((state) => state.repositories);
  // As one text, so that streaming does not draw the page again. A repository whose project was removed is not here any more.
  const used = useEngine((state) => [...new Set([...state.projects, ...[...state.chats.values()].map(({ chat }) => chat)].flatMap((one) => one.repositories.map(({ repositoryId }) => repositoryId)))].join(' '));
  const repositories = all.filter(({ id }) => used.split(' ').includes(id));
  const page = useRef<HTMLDivElement>(null);
  const wanted = useStore(wantedPart);

  useEffect(() => {
    if (!wanted) return;
    wantedPart.set(null);
    const part = page.current!.querySelector(`[data-part="${CSS.escape(wanted)}"]`);
    part?.scrollIntoView({ block: 'start' });
    part?.querySelector<HTMLElement>('input, textarea, button')?.focus({ preventScroll: true });
  }, [wanted]);

  return (
    <div ref={page} className="projects">
      <h2>Projects</h2>
      <p className="dim">
        Without the sandbox, a command can do what you can do in a terminal. With it, a command writes only in the project and in a temporary folder, and Puffin asks for each network address, except in
        Full access. It does not keep a command from reading most of your files, and some tools do not work in it. A change counts from the next turn on.
      </p>
      {projects.map((project) => project.repositories.length > 1 && <Several key={project.id} project={project} />)}
      {repositories.map((repository) => (
        <RepositorySettings key={repository.id} repository={repository} place={placeOf(repository, repositories)} alone={projects.find(({ repositories: list }) => list.length === 1 && list[0]!.repositoryId === repository.id)} />
      ))}
      {!repositories.length && <p>There are no projects yet.</p>}
    </div>
  );
}

const add = (anchor: HTMLElement, { id: projectId, repositories }: Project) =>
  pickRepository(anchor, repositories, (repositoryId) => attempt(request('updateProject', { projectId, repositories: [...repositories, { repositoryId, access: 'change' }] })));

/** A project of more than one repository: which, whether they may change, and how they fit together. */
function Several({ project }: { project: Project }) {
  const all = useEngine((state) => state.repositories);
  const { id: projectId, name, repositories: list, notes } = project;
  const update = (change: { name?: string; repositories?: Project['repositories']; notes?: string | null }) => attempt(request('updateProject', { projectId, ...change }));
  return (
    <section className="project" data-part={projectId} aria-label={`Project ${name}`}>
      <Text label="Name of the project" value={name} onSave={(text) => (text ? update({ name: text }) : Promise.resolve(false))} />
      <p className="dim">New chats in this project work in all of these. The agent starts in the first.</p>
      <ul>
        {list.map(({ repositoryId, access }) => {
          const repository = all.find(({ id }) => id === repositoryId);
          if (!repository) return null;
          const place = placeOf(repository, all);
          const own = repository.name;
          return (
            <li key={repositoryId}>
              <Icon name="folder" />
              <span className="name" data-tip={repository.folder}>
                {own} {place && <small className="dim">{place}</small>}
              </span>
              <span className="seg" role="group" aria-label={`What agents may do in ${own}`}>
                <button type="button" aria-pressed={access === 'change'} onClick={() => void update({ repositories: withAccess(list, repositoryId, 'change') })}>
                  Change
                </button>
                <button type="button" aria-pressed={access === 'read'} onClick={() => void update({ repositories: withAccess(list, repositoryId, 'read') })}>
                  Only read
                </button>
              </span>
              <button
                type="button"
                className="icon"
                aria-label={`Take ${own} out of this project`}
                data-tip="Take it out. Chats that have it keep it"
                onClick={() => {
                  void update({ repositories: list.filter((one) => one.repositoryId !== repositoryId) }).then(() => focusInside(activeTab().id));
                }}
              >
                <Icon name="close" />
              </button>
            </li>
          );
        })}
      </ul>
      <Text
        label="How they fit together"
        hint="Every agent in this project gets this."
        placeholder="The website asks the API for the time zone of a garden."
        value={notes ?? ''}
        isLong
        onSave={(text) => update({ notes: text || null })}
      />
      <ProjectBrowser projectId={projectId} name={name} />
      <AddButton project={project} />
      <Remove project={project} />
    </section>
  );
}

const Remove = ({ project: { id, name } }: { project: Project }) => (
  <div className="setting">
    <span>
      Remove from Puffin
      <small className="dim">Your folder and everything in it stays as it is.</small>
    </span>
    <button type="button" className="tonal" aria-label={`Remove ${name} from Puffin`} onClick={() => void removeProject(id, () => focusInside(activeTab().id))}>
      Remove
    </button>
  </div>
);

const AddButton = ({ project }: { project: Project }) => (
  <button type="button" className="text add" aria-haspopup="menu" aria-label={`Add a repository to ${project.name}`} onClick={(event) => add(event.currentTarget, project)}>
    <Icon name="add" />
    Add a repository
  </button>
);

interface TextProps {
  label: string;
  /** For a screen reader, when there are more with this label. */
  of?: string;
  hint?: string;
  placeholder?: string;
  value: string;
  isLong?: boolean;
  isCode?: boolean;
  /** False when it was refused. What was typed then stays. */
  onSave: (text: string) => Promise<boolean>;
}

/** A setting in words. Leaving it saves, and so does Enter; Escape does not. */
function Text({ label, of, hint, placeholder, value, isLong = false, isCode = false, onSave }: TextProps) {
  const [typed, setTyped] = useState<string | null>(null);
  const save = async () => {
    if (typed === null) return;
    if (typed.trim() === value || (await onSave(typed.trim()))) setTyped(null);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === 'Escape' && typed !== null) {
      event.stopPropagation();
      setTyped(null);
    }
    if (event.key === 'Enter' && !(isLong && event.shiftKey) && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void save();
    }
  };
  const Box = isLong ? 'textarea' : 'input';
  return (
    <label className="textsetting">
      <span>{label}</span>
      <Box
        className={cx('input', isCode && 'codebox')}
        aria-label={of ? `${label} of ${of}` : label}
        aria-description={hint}
        placeholder={placeholder}
        spellCheck={!isCode}
        value={typed ?? value}
        onChange={(event) => setTyped(event.target.value)}
        onBlur={() => void save()}
        onKeyDown={onKeyDown}
      />
      {hint && <small className="dim">{hint}</small>}
    </label>
  );
}

/** `alone`: the project that has only this repository, if there is one. */
function RepositorySettings({ repository, place, alone }: { repository: Repository; place: string | null; alone: Project | undefined }) {
  const { id, name, folder, addresses, allowed, sandbox, test, setup, copies, noWorktrees } = repository;
  const update = (change: { sandbox?: boolean; test?: string | null; setup?: string | null; copies?: string[] }) => attempt(request('updateRepository', { repositoryId: id, ...change }));
  // What the copies of the last chat did not have.
  const missing = useEngine((state) => {
    const chats = [...state.chats.values()].filter(({ chat }) => chat.repositories.some((one) => one.repositoryId === id && one.worktree));
    const last = chats.sort((a, b) => a.chat.createdAt - b.chat.createdAt).at(-1);
    const paths = last?.chat.repositories.find(({ repositoryId }) => repositoryId === id)?.worktree?.missing ?? [];
    return listed(paths.filter((path) => !copies.includes(path.replace(/\/$/, ''))));
  });
  const takeBack = async (work: Promise<unknown>) => {
    if (await attempt(work)) focusInside(activeTab().id); // The button that had the focus is gone.
  };
  return (
    <section className="project" data-part={id} aria-label={name}>
      <h3 data-tip={folder}>
        {name} {place && <small className="dim">{place}</small>}
      </h3>
      {noWorktrees ? (
        <p className="dim">
          <Words text={`${noWorktrees.message} Agents change this folder directly, so there is nothing to accept.`} />
        </p>
      ) : (
        <>
          <Text label="Test command" of={name} hint="Runs after each turn that changed something. The result says how it went. Empty runs nothing." placeholder="Such as npm test" isCode value={test ?? ''} onSave={(text) => update({ test: text || null })} />
          <Text label="Setup command" of={name} hint="Runs once in the copy that each new chat gets. Empty runs nothing." placeholder="Such as npm ci" isCode value={setup ?? ''} onSave={(text) => update({ setup: text || null })} />
          <Text
            label="Files to copy"
            of={name}
            hint={`Files that git leaves out and that each new chat needs, with a comma between them.${missing && ` The last copy did not have ${missing}.`}`}
            placeholder="Such as .env"
            isCode
            value={copies.join(', ')}
            onSave={(text) => update({ copies: text.split(',').map((path) => path.trim()).filter(Boolean) })}
          />
        </>
      )}
      <div className="setting">
        <span>Run commands in a sandbox</span>
        <Switch isOn={sandbox} label={`Run commands in a sandbox, in ${name}`} onChange={(next) => void update({ sandbox: next })} />
      </div>
      {allowed.length > 0 && (
        <>
          <p className="dim">The agent can do these without a question. After you take one back, it asks again from the next turn on, except in Full access. In Auto the agent judges by itself.</p>
          <ul>
            {allowed.map((one) => (
              <Kept key={one.id} icon="check" name={one.rule} allowedAt={one.allowedAt} onTakeBack={() => void takeBack(request('forgetAllowed', { repositoryId: id, id: one.id }))} />
            ))}
          </ul>
        </>
      )}
      {addresses.length > 0 && (
        <p className="dim">
          {sandbox ? 'Commands can reach these addresses without a question. After you take one back, Puffin asks again from the next turn on, except in Full access.' : 'You allowed these addresses. They only matter with the sandbox on.'}
        </p>
      )}
      {addresses.length > 0 ? (
        <ul>
          {addresses.map(({ address, allowedAt }) => (
            <Kept key={address} icon="web" name={address} allowedAt={allowedAt} onTakeBack={() => void takeBack(request('forgetAddress', { repositoryId: id, address }))} />
          ))}
        </ul>
      ) : (
        sandbox && <p className="dim">No addresses. Puffin asks for each one, except in Full access.</p>
      )}
      {alone && <ProjectBrowser projectId={alone.id} name={name} />}
      {alone && !noWorktrees && <AddButton project={alone} />}
      {alone && !alone.studio && <Remove project={alone} />}
    </section>
  );
}

function Kept({ icon, name, allowedAt, onTakeBack }: { icon: IconName; name: string; allowedAt: number; onTakeBack: () => void }) {
  const plain = name.replaceAll('`', '');
  return (
    <li>
      <Icon name={icon} />
      <span className={cx('path', name.includes('`') && 'rule')} data-tip={plain}>
        <Words text={name} />
      </span>
      <small className="dim">since {new Date(allowedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}</small>
      <button type="button" className="text" aria-label={`Take back ${plain}`} onClick={onTakeBack}>
        Take back
      </button>
    </li>
  );
}
