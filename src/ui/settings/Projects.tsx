import { toProblem, type Repository } from '../../protocol/index.ts';
import { request, useEngine } from '../client.ts';
import { Icon } from '../components/Icon.tsx';
import { focusInside } from '../lib/focus.ts';
import { activeTab } from '../panes/workspace.ts';
import { showSnack } from '../shell/state.ts';

/** What you allowed per project, with a way to take it back. */
export function Projects() {
  const projects = useEngine((state) => state.repositories);
  return (
    <>
      <h2>Projects</h2>
      <p className="dim">Commands in a project can reach these network addresses without a question. After you take one back, Puffin asks again from the next turn on.</p>
      {projects.map((project) => (
        <ProjectAddresses key={project.id} project={project} />
      ))}
      {!projects.length && <p>There are no projects yet.</p>}
    </>
  );
}

function ProjectAddresses({ project: { id, name, folder, addresses } }: { project: Repository }) {
  const takeBack = async (address: string) => {
    try {
      await request('forgetAddress', { repositoryId: id, address });
      focusInside(activeTab().id); // The button that had the focus is gone.
    } catch (error) {
      showSnack(toProblem(error).message);
    }
  };
  return (
    <section className="project" aria-label={name}>
      <h3 data-tip={folder}>{name}</h3>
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
        <p className="dim">No addresses. Puffin asks for each one.</p>
      )}
    </section>
  );
}
