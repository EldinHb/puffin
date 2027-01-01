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
// After all others: fingers, then a phone.
import './styles/touch.css';
import './styles/phone.css';
import './styles/xterm.css';
import { engineState, subscribe } from './client.ts';
import { resumeSending } from './chat/actions.ts';
import { resumeAdding } from './chat/add-files.ts';
import { followFiles } from './chat/kept-files.ts';
import { holdEarlyClicks } from './inbox/early.ts';
import { listenToKeys } from './commands/keys.ts';
import { followInbox, inbox, openInbox } from './inbox/inbox.ts';
import { focusInside } from './lib/focus.ts';
import { loadParts } from './lib/later.tsx';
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
import { followBack } from './lib/back.ts';
import { Nav } from './shell/Phone.tsx';
import { followPhone } from './shell/phone.ts';
import { followScreen, screen } from './theme/screen.ts';
import { useStore } from './lib/store.ts';
import { followNewDevices } from './remote/came.ts';
import { followOthers } from './remote/others.ts';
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

function NavOnAPhone() {
  return useStore(screen, ({ kind }) => kind === 'phone') ? <Nav /> : null;
}

const root = (id: string) => createRoot(document.getElementById(id)!);
const draw = (id: string, node: ReactNode) => root(id).render(<StrictMode>{node}</StrictMode>);

addPlugins(filesWindow, searchWindow, terminalWindow, gitWindow, boardWindow, browserWindow, schedulesWindow);
drawOutside(outsideWindow);
followScreen();
followAppearance();
followFonts();
followLookForPanels();
followZoom();
const over = root('over');
over.render(<Starting />);
// In the window the large parts are there before anything is drawn, so that it behaves as if they were never apart.
if (!window.puffin.afar) await loadParts();

// The sidebar, the working area and what floats over them are separate trees. Choosing a category
// cannot draw the work again, and nothing that happens in the work can touch the sidebar.
const start = () => {
  if (engineState().connection !== 'online') return false;
  followBrowser(followPoint);
  followPanels(placeOfPlugin);
  // Only for the code of added plugins, which is not drawn from another device.
  if (!window.puffin.afar) followProjectsOnScreen();
  followEngine();
  followNotices();
  followInbox();
  followNewDevices();
  followOthers();
  holdEarlyClicks();
  listenToKeys();
  followFiles();
  resumeSending();
  followPhone();
  draw(
    'shell',
    <>
      <Rail />
      <Sidebar />
      <NavOnAPhone />
    </>,
  );
  flushSync(() => draw('work', <WorkArea />));
  resumeAdding(); // Now that it is known which tabs are in view.
  focusInside(activeTab().id);
  // A device that was just added begins with what waits, if anything does.
  if (sessionStorage.getItem('puffin-added') !== null) {
    sessionStorage.removeItem('puffin-added');
    if (inbox.get().count) openInbox();
  }
  if (window.puffin.bare && window.puffin.bare !== 'afar') showSnack(window.puffin.bare === 'crashed' ? 'The window crashed twice, so Puffin opened without the plugins you added' : 'Puffin opened without the plugins you added');
  draw('top', <Connection />);
  // Now and not in a moment: the first key can be Command K, and what is typed after it may not go into the tab.
  flushSync(() =>
    over.render(
      <StrictMode>
        <Overlays />
      </StrictMode>,
    ),
  );
  followBack();
  return true;
};

if (!start()) {
  const stop = subscribe(() => {
    if (start()) stop();
  });
}
