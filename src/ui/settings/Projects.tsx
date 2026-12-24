import { toProblem, type Repository } from '../../protocol/index.ts';
import { request, useEngine } from '../client.ts';
import { Icon } from '../components/Icon.tsx';
import type { IconName } from '../icons/icons.ts';
import { Words } from '../components/Words.tsx';
import { cx } from '../lib/text.ts';
import { focusInside } from '../lib/focus.ts';
import { activeTab } from '../panes/workspace.ts';
import { showSnack } from '../shell/state.ts';

/** Per project: whether commands run in a sandbox, and what you allowed there, with a way to take it back. */
export function Projects() {
  const projects = useEngine((state) => state.repositories);
  return (
    <>
      <h2>Projects</h2>
      <p className="dim">
        Without the sandbox, a command can do what you can do in a terminal. With it, a command writes only in the project and in a temporary folder, and Puffin asks for each network address, except in
        Full access. It does not keep a command from reading most of your files, and some tools do not work in it. A change counts from the next turn on.
      </p>
      {projects.map((project) => (
        <ProjectSettings key={project.id} project={project} />
      ))}
      {!projects.length && <p>There are no projects yet.</p>}
    </>
  );
}

function ProjectSettings({ project: { id, name, folder, addresses, allowed, sandbox } }: { project: Repository }) {
  const setSandbox = async () => {
    try {
      await request('updateRepository', { repositoryId: id, sandbox: !sandbox });
    } catch (error) {
      showSnack(toProblem(error).message);
    }
  };
  const takeBack = async (work: Promise<unknown>) => {
    try {
      await work;
      focusInside(activeTab().id); // The button that had the focus is gone.
    } catch (error) {
      showSnack(toProblem(error).message);
    }
  };
  return (
    <section className="project" aria-label={name}>
      <h3 data-tip={folder}>{name}</h3>
      <div className="setting">
        <span>Run commands in a sandbox</span>
        <button type="button" role="switch" className="switch" aria-checked={sandbox} aria-label={`Run commands in a sandbox, in ${name}`} onClick={() => void setSandbox()}>
          <i>{sandbox && <Icon name="check" />}</i>
        </button>
      </div>
      {allowed.length > 0 && (
        <>
          <p className="dim">The agent can do these without a question. After you take one back, it asks again from the next turn on.</p>
          <ul>
            {allowed.map((one) => (
              <Kept key={one.id} icon="check" name={one.rule} allowedAt={one.allowedAt} onTakeBack={() => void takeBack(request('forgetAllowed', { repositoryId: id, id: one.id }))} />
            ))}
          </ul>
        </>
      )}
      {addresses.length > 0 && (
        <p className="dim">
          {sandbox ? 'Commands can reach these addresses without a question. After you take one back, Puffin asks again from the next turn on.' : 'You allowed these addresses. They only matter with the sandbox on.'}
        </p>
      )}
      {addresses.length > 0 ? (
        <ul>
          {addresses.map(({ address, allowedAt }) => (
            <Kept key={address} icon="web" name={address} allowedAt={allowedAt} onTakeBack={() => void takeBack(request('forgetAddress', { repositoryId: id, address }))} />
          ))}
        </ul>
      ) : (
        sandbox && <p className="dim">No addresses. Puffin asks for each one.</p>
      )}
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
