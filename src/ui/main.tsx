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
import './styles/settings.css';
import './styles/palette.css';
import { engineState, subscribe } from './client.ts';
import { resumeSending } from './chat/actions.ts';
import { listenToKeys } from './commands/keys.ts';
import { Boundary, Broken } from './components/Boundary.tsx';
import { focusInside } from './lib/focus.ts';
import { activeTab } from './panes/workspace.ts';
import { WorkArea } from './panes/WorkArea.tsx';
import { followEngine } from './shell/follow.ts';
import { followNotices } from './shell/notices.ts';
import { Connection, Overlays, Starting } from './shell/Overlays.tsx';
import { Rail } from './shell/Rail.tsx';
import { Sidebar } from './shell/Sidebar.tsx';
import { followZoom } from './shell/zoom.ts';
import { followAppearance } from './theme/theme.ts';

const root = (id: string) => createRoot(document.getElementById(id)!);
const draw = (id: string, node: ReactNode) => root(id).render(<StrictMode>{node}</StrictMode>);

followAppearance();
followZoom();
const over = root('over');
over.render(<Starting />);

// The sidebar, the working area and what floats over them are separate trees. Choosing a category
// cannot draw the work again, and nothing that happens in the work can touch the sidebar.
const start = () => {
  if (engineState().connection !== 'online') return false;
  followEngine();
  followNotices();
  listenToKeys();
  resumeSending();
  draw(
    'shell',
    <>
      <Rail />
      <Boundary fallback={(again) => <Broken what="Something went wrong here." next="Your chats are still there." action="Try again" onAction={again} />}>
        <Sidebar />
      </Boundary>
    </>,
  );
  flushSync(() => draw('work', <WorkArea />));
  focusInside(activeTab().id);
  draw('top', <Connection />);
  over.render(
    <StrictMode>
      <Overlays />
    </StrictMode>,
  );
  return true;
};

if (!start()) {
  const stop = subscribe(() => {
    if (start()) stop();
  });
}
