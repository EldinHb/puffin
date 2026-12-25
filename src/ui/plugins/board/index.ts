import type { WindowPlugin } from '../../../plugin-api/index.ts';
import { goToAsk } from '../../chat/actions.ts';
import { engineState } from '../../client.ts';
import { match } from '../../commands/match.ts';
import { focusInside } from '../../lib/focus.ts';
import { openTab } from '../../panes/workspace.ts';
import { openTask } from '../../team/open.ts';
import { whereNow } from '../where.ts';
import { BoardList } from './BoardList.tsx';
import { BoardTab } from './BoardTab.tsx';
import { allCards } from './cards.ts';

const MOST_FOUND = 8;
const projectOf = (id: string) => engineState().projects.find((one) => one.id === id);

export const boardWindow: WindowPlugin = {
  id: 'board',
  sidebars: { board: BoardList },
  tabs: {
    board: {
      title: (about) => (engineState().projects.length > 1 ? `Board: ${projectOf(about)?.name ?? ''}` : 'Board'),
      exists: (about) => projectOf(about) !== undefined,
      View: BoardTab,
    },
  },
  commands: () => {
    const { project } = whereNow();
    return { open: { run: () => focusInside(openTab('board.board', project!.id).id), cannot: project ? null : 'Open a folder first.' } };
  },
  /** The tasks, in the order of how well they match. */
  find: (text) =>
    Promise.resolve(
      allCards(Date.now())
        .flatMap((card) => {
          const hit = match(text, { id: card.id, title: card.title });
          return hit ? [{ card, score: hit.score }] : [];
        })
        .sort((a, b) => b.score - a.score)
        .slice(0, MOST_FOUND)
        .map(({ card: { id, chatId, chatTitle, taskId, title, text, asks } }) => ({
          id: `task ${id}`,
          title,
          sub: `${chatTitle} · ${text}`,
          icon: 'checklist',
          kind: 'Task',
          run: () => (asks ? goToAsk(chatId, asks.itemId) : openTask(chatId, taskId!)),
        })),
    ),
};
