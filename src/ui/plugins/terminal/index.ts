import type { WindowPlugin } from '../../../plugin-api/index.ts';
import { focusInside } from '../../lib/focus.ts';
import { openTab } from '../../panes/workspace.ts';
import { all, end, newTerminal, newTerminalNearby, NO_PLACE, placesNearby, placeText, TERMINAL, terminalOf, withoutTab } from './terminals.ts';
import { TerminalTab } from './TerminalTab.tsx';

export const terminalWindow: WindowPlugin = {
  id: 'terminal',
  sidebars: {},
  tabs: {
    terminal: {
      title: (about) => terminalOf(about)?.program ?? 'Terminal',
      // Also one that ended with Puffin: the tab offers a new one in the same folder.
      exists: () => true,
      subscribe: (listener) => all.subscribe({}, listener),
      choices: () => [
        ...placesNearby().map((place) => ({ text: 'New terminal', sub: placeText(place), run: () => void newTerminal(place) })),
        ...withoutTab().map(({ id, program, place }) => ({ text: program ?? 'Terminal', sub: `Still open. ${placeText(place)}`, run: () => focusInside(openTab(TERMINAL, id).id) })),
      ],
      closed(about) {
        const program = terminalOf(about)?.program;
        if (program) return `${program} goes on without its tab.`;
        void end(about).catch(() => {}); // Offline: it is there again in the list of the +.
        return null;
      },
      View: TerminalTab,
    },
  },
  commands: () => ({ new: { run: newTerminalNearby, cannot: placesNearby().length ? null : NO_PLACE } }),
};
