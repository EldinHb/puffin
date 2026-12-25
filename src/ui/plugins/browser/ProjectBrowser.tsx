import { useCallback, useEffect, useState } from 'react';
import { toProblem } from '../../../protocol/index.ts';
import { useEngine } from '../../client.ts';
import { Icon } from '../../components/Icon.tsx';
import { focusInside } from '../../lib/focus.ts';
import { activeTab } from '../../panes/workspace.ts';
import { showSnack } from '../../shell/state.ts';
import { pluginsOn } from '../registry.ts';
import { browse, link } from './pages.ts';

type Sites = Awaited<ReturnType<typeof link.call<'sites'>>>['sites'];

/** In the settings of a project: where its agents may be in the browser, and all that its pages keep. */
export function ProjectBrowser({ projectId, name }: { projectId: string; name: string }) {
  const isOn = useEngine((state) => pluginsOn(state).some(({ id }) => id === 'browser'));
  return isOn && <Kept projectId={projectId} name={name} />;
}

function Kept({ projectId, name }: { projectId: string; name: string }) {
  const [sites, setSites] = useState<Sites>([]);
  const [isAsking, setAsking] = useState(false);
  // It is a call and no topic, so it is asked again after each change here, and when a question was answered.
  const answered = useEngine(({ chats }) => [...chats.values()].filter(({ chat }) => chat.projectId === projectId).reduce((sum, { items }) => sum + items.filter((item) => item.kind === 'approval' && item.state === 'answered').length, 0));
  const ask = useCallback(() => link.call('sites', { projectId }).then((all) => setSites(all.sites)), [projectId]);
  useEffect(() => void ask().catch(() => {}), [ask, answered]);

  const attempt = async (work: Promise<unknown>, said?: string) => {
    try {
      await work;
      await ask();
      if (said) showSnack(said);
      focusInside(activeTab().id); // The button that had the focus is gone.
    } catch (error) {
      const { message, fix } = toProblem(error);
      showSnack([message, fix].filter(Boolean).join(' '));
    }
  };
  const forget = () => {
    setAsking(false);
    void attempt(browse('forget', { projectId }), `The browser forgot everything of ${name}.`);
  };

  return (
    <>
      {sites.length > 0 && (
        <>
          <p className="dim">Agents may use these sites in the browser without a question. After you take one back, they ask again.</p>
          <ul>
            {sites.map(({ site, signedIn }) => (
              <li key={site}>
                <Icon name="language" />
                <span className="path" data-tip={site}>
                  {site}
                </span>
                {signedIn && <small className="dim">also when you are signed in</small>}
                <button type="button" className="text" aria-label={`Take back ${site} in the browser`} onClick={() => void attempt(link.call('forgetSite', { projectId, site }))}>
                  Take back
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      <div className="setting">
        <span>
          What the browser keeps
          <small className="dim">{isAsking ? 'You will be signed out of all sites in this project. This cannot be undone.' : 'Sign-ins, storage and files of sites that you open in this project. On this computer only.'}</small>
        </span>
        {isAsking ? (
          <span className="row">
            <button type="button" className="text" onClick={() => setAsking(false)}>
              Cancel
            </button>
            <button type="button" className="filled" autoFocus onClick={forget}>
              Forget everything
            </button>
          </span>
        ) : (
          <button type="button" className="tonal" aria-label={`Forget everything that the browser keeps of ${name}`} onClick={() => setAsking(true)}>
            Forget everything
          </button>
        )}
      </div>
    </>
  );
}
