import { useRef } from 'react';
import { Confirm } from './Confirm.tsx';
import { removeProjectNow } from './remove-project.ts';
import { leavingProject, type LeavingProject } from './state.ts';

/** Asks before a project goes in which something still goes on. Any other project goes at once. */
export function ProjectRemoval({ projectId, name, goesOn, stops, leave }: LeavingProject) {
  const cancel = useRef<HTMLButtonElement>(null);
  const close = () => leavingProject.set(null);
  const remove = () => {
    close();
    void removeProjectNow(projectId, leave);
  };
  return (
    <Confirm
      title={`Remove ${name} from Puffin?`}
      safe={cancel}
      onClose={close}
      buttons={
        <>
          <button type="button" className="text" ref={cancel} onClick={close}>
            Cancel
          </button>
          <button type="button" className="filled" onClick={remove}>
            {stops ? 'Stop them and remove' : 'Remove'}
          </button>
        </>
      }
    >
      <p>Your folder and everything in it stays as it is. In Puffin this is still going on:</p>
      <ul className="gaps">
        {goesOn.map((one) => (
          <li key={one}>{one}</li>
        ))}
      </ul>
      <p className="dim">You can take this back for 14 days: add the same folder again, and its chats and their work are there.</p>
    </Confirm>
  );
}
