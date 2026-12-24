import type { KeyboardEvent } from 'react';
import { needsYou } from '../../protocol/index.ts';
import { useEngine } from '../client.ts';
import { Icon } from '../components/Icon.tsx';
import { useStore } from '../lib/store.ts';
import { cx } from '../lib/text.ts';
import { CATEGORIES, chooseCategory, remember, side } from './state.ts';

/** The categories. The number says how many things wait for you, wherever you are. */
export function Rail() {
  const { category, isOpen } = useStore(side);
  const waiting = useEngine((state) => needsYou(state).length);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const by = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!by) return;
    event.preventDefault();
    const buttons = [...event.currentTarget.querySelectorAll('button')];
    buttons.at((buttons.indexOf(event.target as HTMLButtonElement) + by) % buttons.length)?.focus();
  };

  return (
    <nav id="rail" aria-label="Categories" onKeyDown={onKeyDown}>
      {CATEGORIES.map(({ id, name, icon, isLast }) => {
        const isChosen = id === category;
        const count = id === 'chats' ? waiting : 0;
        return [
          isLast && <span key="gap" className="grow" />,
          <button
            key={id}
            type="button"
            className={cx(isChosen && (isOpen ? 'open' : 'was'))}
            aria-expanded={isChosen && isOpen}
            aria-label={count ? `${name}, ${count} waiting for you` : name}
            data-tip={name}
            tabIndex={isChosen ? 0 : -1}
            onClick={() => {
              chooseCategory(id);
              remember(`cat:${id}`);
            }}
          >
            <Icon name={icon} filled={isChosen && isOpen} />
            {count > 0 && (
              <span className="badge" aria-hidden="true">
                {count}
              </span>
            )}
          </button>,
        ];
      })}
    </nav>
  );
}
