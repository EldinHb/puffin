import type { KeyboardEvent } from 'react';
import { useEngine } from '../client.ts';
import { Icon } from '../components/Icon.tsx';
import { inbox } from '../inbox/inbox.ts';
import { drawNow } from '../lib/focus.ts';
import { useStore } from '../lib/store.ts';
import { cx } from '../lib/text.ts';
import { asksIn } from '../plugins/outside/panels.ts';
import { Badge, useBadge } from '../plugins/outside/slots.tsx';
import { chooseCategory, remember, useCategories, type Category } from './state.ts';

/** The categories. */
export function Rail() {
  const { all, shown, isOpen } = useCategories();

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const by = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!by) return;
    event.preventDefault();
    const buttons = [...event.currentTarget.querySelectorAll('button')];
    buttons.at((buttons.indexOf(event.target as HTMLButtonElement) + by) % buttons.length)?.focus();
  };

  return (
    <nav id="rail" aria-label="Categories" onKeyDown={onKeyDown}>
      {all.filter(({ id, isHidden }) => !isHidden || (id === shown.id && isOpen)).map((category) => [
        category.isLast && <span key="gap" className="grow" />,
        <CategoryButton key={category.id} category={category} isChosen={category.id === shown.id} isOpen={category.id === shown.id && isOpen} />,
      ])}
    </nav>
  );
}

/** The number at the Inbox says how many things wait for you, wherever you are. */
function CategoryButton({ category: { id, name, icon }, isChosen, isOpen }: { category: Category; isChosen: boolean; isOpen: boolean }) {
  const count = useStore(inbox, (now) => (id === 'inbox' ? now.count : 0));
  const badge = useBadge(id);
  // A panel in a closed sidebar is not in view. In one that is open the question is.
  const waits = useEngine(({ pluginAsks }) => isChosen && !isOpen && asksIn(document.getElementById('side'), pluginAsks));
  const says = waits ? 'needs your approval' : count ? `${count} waiting for you` : badge && (badge.text || 'marked by its plugin');
  return (
    <button
      type="button"
      className={cx(isChosen && (isOpen ? 'open' : 'was'))}
      aria-expanded={isOpen}
      aria-label={says ? `${name}, ${says}` : name}
      data-tip={name}
      tabIndex={isChosen ? 0 : -1}
      onClick={() => {
        chooseCategory(id);
        remember(`cat:${id}`);
        drawNow();
        // Such as the box of Search. A list keeps the focus here.
        document.querySelector<HTMLElement>('#side:not([inert]) [data-first]')?.focus();
      }}
    >
      <Icon name={icon} filled={isOpen} />
      {count > 0 && (
        <span className="badge" aria-hidden="true">
          {count > 99 ? '99+' : count}
        </span>
      )}
      {waits && (
        <span className="badge" aria-hidden="true">
          !
        </span>
      )}
      {!count && !waits && badge && <Badge badge={badge} />}
    </button>
  );
}
