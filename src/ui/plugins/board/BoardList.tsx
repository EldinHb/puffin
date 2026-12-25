import { focusInside } from '../../lib/focus.ts';
import { useStore } from '../../lib/store.ts';
import { cx } from '../../lib/text.ts';
import { openTab } from '../../panes/workspace.ts';
import { SideScroll, useIsShown } from '../../shell/Sidebar.tsx';
import { useMade } from '../../team/follow.ts';
import { ProjectHead } from '../PlaceHead.tsx';
import { useWhere } from '../where.ts';
import { boardOf, onlyChat } from './cards.ts';

/** All tasks of the project, or those of one chat. */
export function BoardList() {
  const { project } = useWhere();
  const cards = useMade((state) => boardOf(state, project?.id, Date.now()));
  const chats = [...new Map(cards.map(({ chatId, chatTitle }) => [chatId, chatTitle]))];
  const chosen = useStore(onlyChat, (all) => all[project?.id ?? '']);
  const isShown = useIsShown('board.board', project?.id ?? '');
  const show = (chatId?: string) => {
    onlyChat.set((all) => ({ ...all, [project!.id]: chatId ?? '' }));
    focusInside(openTab('board.board', project!.id).id);
  };
  const now = chats.some(([id]) => id === chosen) ? chosen : undefined;
  const row = (chatId: string | undefined, title: string, count: number) => {
    const isNow = isShown && now === chatId;
    return (
      <button key={chatId ?? 'all'} type="button" className={cx('item', isNow && 'cur')} aria-current={isNow || undefined} onClick={() => show(chatId)}>
        <span className="t">{title}</span>
        <small>{count}</small>
      </button>
    );
  };
  return (
    <>
      <ProjectHead title="Board" project={project} />
      <SideScroll category="board">
        {project && row(undefined, 'All tasks', cards.length)}
        {chats.length > 0 && (
          <section>
            <h3>From one chat</h3>
            {chats.map(([id, title]) => row(id, title, cards.filter(({ chatId }) => chatId === id).length))}
          </section>
        )}
        {!chats.length && <p className="dim pad">Tasks show up here when agents work as a team in a chat.</p>}
      </SideScroll>
    </>
  );
}
