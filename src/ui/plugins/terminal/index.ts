import type { WindowPlugin } from '../../../plugin-api/index.ts';
import { OpenTerminals } from './OpenTerminals.tsx';
import { all, end, newTerminal, newTerminalNearby, NO_PLACE, placesNearby, placeText, terminalOf } from './terminals.ts';
import { later } from '../../lib/later.tsx';

const TerminalTab = later(() => import('./TerminalTab.tsx').then((part) => part.TerminalTab));

export const terminalWindow: WindowPlugin = {
  id: 'terminal',
  sidebars: {},
  tabs: {
    terminal: {
      title: (about) => terminalOf(about)?.program ?? 'Terminal',
      // Also one that ended with Puffin: the tab offers a new one in the same folder.
      exists: () => true,
      subscribe: (listener) => all.subscribe({}, listener),
      choices: () => placesNearby().map((place) => ({ text: 'New terminal', sub: placeText(place), run: () => void newTerminal(place) })),
      closed(about) {
        const program = terminalOf(about)?.program;
        if (program) return `${program} goes on without its tab. You find it in the list of chats.`;
        void end(about).catch(() => {}); // Offline: it is there again in the list of chats.
        return null;
      },
      View: TerminalTab,
    },
  },
  InChats: OpenTerminals,
  commands: () => ({ new: { run: newTerminalNearby, cannot: placesNearby().length ? null : NO_PLACE } }),
};
