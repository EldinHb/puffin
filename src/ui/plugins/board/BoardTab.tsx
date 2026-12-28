import { useLayoutEffect, useRef } from 'react';
import type { TabProps } from '../../../plugin-api/index.ts';
import { goToAsk } from '../../chat/actions.ts';
import { Icon } from '../../components/Icon.tsx';
import { AgentMark } from '../../components/Mark.tsx';
import { enter, wantsLessMotion } from '../../lib/motion.ts';
import { useStore } from '../../lib/store.ts';
import { cx } from '../../lib/text.ts';
import { useMade } from '../../team/follow.ts';
import { openTask } from '../../team/open.ts';
import { boardOf, inColumns, onlyChat, type Card } from './cards.ts';

/** The tasks of the teams in one project. Cards move because work happened, never by hand. */
export function BoardTab({ about: projectId, isInView }: TabProps) {
  const only = useStore(onlyChat, (all) => all[projectId]);
  const all = useMade((state) => boardOf(state, projectId, Date.now()));
  // A chat that has none any more hides nothing.
  const chatId = all.some((one) => one.chatId === only) ? only : undefined;
  const cards = chatId ? all.filter((one) => one.chatId === chatId) : all;
  const element = useRef<HTMLDivElement>(null);
  useGlide(element, chatId ?? 'all', cards, isInView);

  if (!cards.length) {
    return (
      <div className="empty">
        <h2>No tasks yet</h2>
        <p>Tasks appear here when agents work as a team on something you asked for in a chat. Accepted work stays for a week.</p>
      </div>
    );
  }
  return (
    <div className="scroll" tabIndex={0} data-first role="region" aria-label="Board">
      <div className="board" ref={element}>
        {inColumns(cards).map(({ id, name, cards }) => (
          <section key={id} aria-label={name}>
            <h3>
              {name} <span>{cards.length}</span>
            </h3>
            {cards.map((card) => (
              <TaskCard key={card.id} card={card} />
            ))}
            {!cards.length && <p className="dim none">Nothing here</p>}
          </section>
        ))}
      </div>
    </div>
  );
}

function TaskCard({ card: { id, chatId, chatTitle, taskId, title, worker, look, isWorking, text, asks } }: { card: Card }) {
  return (
    <button type="button" className={cx('tcard', asks && 'need')} data-card={id} onClick={() => (asks ? goToAsk(chatId, asks.itemId) : openTask(chatId, taskId!))}>
      <b>{title}</b>
      <span className="dim">{chatTitle}</span>
      <span className="who">
        <AgentMark {...look} isWorking={isWorking} />
        {asks ? (
          <span>
            {worker}
            <b>
              <Icon name={asks.icon} />
              {text}
            </b>
          </span>
        ) : (
          <span>
            {worker} · {text}
          </span>
        )}
      </span>
    </button>
  );
}

/** A card glides from its old place to its new one, and a new card enters. Showing other cards moves nothing. */
function useGlide(element: React.RefObject<HTMLElement | null>, shown: string, cards: Card[], isInView: boolean) {
  const before = useRef<{ shown: string; places: Map<string, { x: number; y: number; column: string }> } | null>(null);
  useLayoutEffect(() => {
    const own = element.current;
    if (!own || !isInView) {
      before.current = null;
      return;
    }
    const from = own.getBoundingClientRect();
    const places = new Map(
      cards.map(({ id, column }) => {
        const { offsetLeft: x, offsetTop: y } = own.querySelector<HTMLElement>(`[data-card="${CSS.escape(id)}"]`)!;
        return [id, { x, y, column }];
      }),
    );
    const old = before.current;
    before.current = { shown, places };
    if (old?.shown !== shown || wantsLessMotion() || !from.width) return;
    const style = getComputedStyle(document.documentElement);
    for (const [id, { x, y, column }] of places) {
      const card = own.querySelector(`[data-card="${CSS.escape(id)}"]`)!;
      const was = old.places.get(id);
      if (!was) enter(card, 'grow');
      else if (was.column !== column) {
        card.animate([{ transform: `translate(${was.x - x}px, ${was.y - y}px)`, zIndex: 1 }, { transform: 'none', zIndex: 1 }], { duration: parseFloat(style.getPropertyValue('--move')) * 1000, easing: style.getPropertyValue('--glide').trim() });
      }
    }
  }, [element, shown, cards, isInView]);
}
