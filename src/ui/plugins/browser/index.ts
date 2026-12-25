import type { WindowPlugin } from '../../../plugin-api/index.ts';
import { engineState } from '../../client.ts';
import { BrowserTab } from './BrowserTab.tsx';
import { isOriginThere, keptPage, NO_PROJECT, openPage, originsNearby, pageOf, pages, tell } from './pages.ts';
import { nameOfPage } from './words.ts';

export const browserWindow: WindowPlugin = {
  id: 'browser',
  sidebars: {},
  tabs: {
    page: {
      title: (about) => nameOfPage(pageOf(about) ?? keptPage(about)),
      exists(about) {
        const origin = pageOf(about) ?? keptPage(about);
        return pages.get() === null || (origin !== null && isOriginThere(origin));
      },
      subscribe: pages.subscribe,
      choices: () =>
        originsNearby().map((origin) => ({
          text: 'Browser',
          sub: origin.chatId === null ? 'Only yours. No agent uses it' : `Shared with “${engineState().chats.get(origin.chatId)?.chat.title}”`,
          run: () => void openPage(origin),
        })),
      closed(about) {
        tell('close', { pageId: about });
        return null;
      },
      View: BrowserTab,
    },
  },
  commands: () => {
    const [origin] = originsNearby();
    return { open: { run: () => origin && void openPage(origin, { isBeside: true }), cannot: origin ? null : NO_PROJECT } };
  },
};
