import { toProblem, type Project } from '../../protocol/index.ts';
import { request, useEngine } from '../client.ts';
import { Icon } from '../components/Icon.tsx';
import { focusInside } from '../lib/focus.ts';
import { activeTab } from '../panes/workspace.ts';
import { showSnack } from '../shell/state.ts';

/** Per project: whether commands run in a sandbox, and what you allowed there, with a way to take it back. */
export function Projects() {
  const projects = useEngine((state) => state.projects);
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

function ProjectSettings({ project: { id, name, folder, addresses, sandbox } }: { project: Project }) {
  const setSandbox = async () => {
    try {
      await request('updateProject', { projectId: id, sandbox: !sandbox });
    } catch (error) {
      showSnack(toProblem(error).message);
    }
  };
  const takeBack = async (address: string) => {
    try {
      await request('forgetAddress', { projectId: id, address });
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
      {addresses.length > 0 && (
        <p className="dim">
          {sandbox ? 'Commands can reach these addresses without a question. After you take one back, Puffin asks again from the next turn on.' : 'You allowed these addresses. They only matter with the sandbox on.'}
        </p>
      )}
      {addresses.length > 0 ? (
        <ul>
          {addresses.map(({ address, allowedAt }) => (
            <li key={address}>
              <Icon name="web" />
              <span className="path" data-tip={address}>
                {address}
              </span>
              <small className="dim">since {new Date(allowedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}</small>
              <button type="button" className="text" aria-label={`Take back ${address}`} onClick={() => void takeBack(address)}>
                Take back
              </button>
            </li>
          ))}
        </ul>
      ) : (
        sandbox && <p className="dim">No addresses. Puffin asks for each one.</p>
      )}
    </section>
  );
}
