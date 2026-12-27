import { StrictMode, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import './styles/base.css';
import './styles/controls.css';
import './styles/shell.css';
import './styles/panes.css';
import './styles/chat.css';
import './styles/changes.css';
import './styles/approval.css';
import './styles/tools.css';
import './styles/team.css';
import './styles/inbox.css';
import './styles/settings.css';
import './styles/palette.css';
import { engineState, subscribe } from './client.ts';
import { resumeSending } from './chat/actions.ts';
import { resumeAdding } from './chat/add-files.ts';
import { followFiles } from './chat/kept-files.ts';
import { holdEarlyClicks } from './inbox/early.ts';
import { listenToKeys } from './commands/keys.ts';
import { followInbox } from './inbox/inbox.ts';
import { focusInside } from './lib/focus.ts';
import { activeTab } from './panes/workspace.ts';
import { boardWindow } from './plugins/board/index.ts';
import { browserWindow } from './plugins/browser/index.ts';
import { followBrowser } from './plugins/browser/pages.ts';
import { followPoint } from './plugins/browser/point.ts';
import { filesWindow } from './plugins/files/index.ts';
import { gitWindow } from './plugins/git/index.ts';
import { outsideWindow, placeOfPlugin } from './plugins/outside/half.tsx';
import { followProjectsOnScreen } from './plugins/outside/on-screen.ts';
import { followPanels } from './plugins/outside/panels.ts';
import { addPlugins, drawOutside } from './plugins/registry.ts';
import { schedulesWindow } from './plugins/schedules/index.ts';
import { searchWindow } from './plugins/search/index.ts';
import { terminalWindow } from './plugins/terminal/index.ts';
import { WorkArea } from './panes/WorkArea.tsx';
import { followEngine } from './shell/follow.ts';
import { followNotices } from './shell/notices.ts';
import { showSnack } from './shell/state.ts';
import { Connection, Overlays, Starting } from './shell/Overlays.tsx';
import { Rail } from './shell/Rail.tsx';
import { Sidebar } from './shell/Sidebar.tsx';
import { followZoom } from './shell/zoom.ts';
import { followFonts } from './theme/fonts.ts';
import { followLookForPanels } from './theme/panels.ts';
import { followAppearance } from './theme/theme.ts';

const root = (id: string) => createRoot(document.getElementById(id)!);
const draw = (id: string, node: ReactNode) => root(id).render(<StrictMode>{node}</StrictMode>);

addPlugins(filesWindow, searchWindow, terminalWindow, gitWindow, boardWindow, browserWindow, schedulesWindow);
drawOutside(outsideWindow);
followAppearance();
followFonts();
followLookForPanels();
followZoom();
const over = root('over');
over.render(<Starting />);

// The sidebar, the working area and what floats over them are separate trees. Choosing a category
// cannot draw the work again, and nothing that happens in the work can touch the sidebar.
const start = () => {
  if (engineState().connection !== 'online') return false;
  followBrowser(followPoint);
  followPanels(placeOfPlugin);
  followProjectsOnScreen();
  followEngine();
  followNotices();
  followInbox();
  holdEarlyClicks();
  listenToKeys();
  followFiles();
  resumeSending();
  draw(
    'shell',
    <>
      <Rail />
      <Sidebar />
    </>,
  );
  flushSync(() => draw('work', <WorkArea />));
  resumeAdding(); // Now that it is known which tabs are in view.
  focusInside(activeTab().id);
  if (window.puffin.bare) showSnack(window.puffin.bare === 'crashed' ? 'The window crashed twice, so Puffin opened without the plugins you added' : 'Puffin opened without the plugins you added');
  draw('top', <Connection />);
  // Now and not in a moment: the first key can be Command K, and what is typed after it may not go into the tab.
  flushSync(() =>
    over.render(
      <StrictMode>
        <Overlays />
      </StrictMode>,
    ),
  );
  return true;
};

if (!start()) {
  const stop = subscribe(() => {
    if (start()) stop();
  });
}
