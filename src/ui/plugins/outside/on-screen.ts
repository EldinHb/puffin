import { engineState, onBack, request, subscribe } from '../../client.ts';
import { area, tabsInView, workspace } from '../../panes/workspace.ts';
import { followWhere, whereNow } from '../where.ts';

// The code of plugins that fills slots runs for the projects that are on the screen, and for no others.

/** Those of the chats in view, and the one of the sidebar, which the badges are about. */
function projectsOnScreen(): string[] {
  const { chats } = engineState();
  const ofChats = tabsInView().map(({ kind, about }) => (kind === 'chat' && about ? chats.get(about)?.chat.projectId : undefined));
  return [...new Set([whereNow().project?.id, ...ofChats])].filter((id) => id !== undefined).sort();
}

/** Once, before anything is drawn. */
export function followProjectsOnScreen() {
  let told = '';
  const tell = () => {
    if (engineState().connection !== 'online') return;
    const projectIds = projectsOnScreen();
    const now = projectIds.join(' ');
    if (now === told) return;
    told = now;
    request('showPlugins', { projectIds }).catch(() => (told = '')); // The next change says it again.
  };
  subscribe(tell);
  workspace.subscribe(tell);
  area.subscribe(tell);
  followWhere(tell);
  // The engine forgets it with the connection.
  onBack(() => {
    told = '';
    tell();
  });
  tell();
}
