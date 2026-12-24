import { useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { Icon } from '../components/Icon.tsx';
import type { IconName } from '../icons/icons.ts';
import { focusedPane } from '../panes/tree.ts';
import { openTab, workspace } from '../panes/workspace.ts';
import { useStore } from '../lib/store.ts';
import { cx } from '../lib/text.ts';
import { SETTINGS } from '../settings/pages.ts';
import { ChatList } from './ChatList.tsx';
import { CATEGORIES, remember, side, type CategoryId } from './state.ts';

const LISTS: Record<CategoryId, () => ReactNode> = { chats: ChatList, settings: SettingsList };

/** Lists what is in the chosen category. A click opens it in the working area. */
export function Sidebar() {
  const { category, isOpen } = useStore(side);
  const List = LISTS[category];

  useLayoutEffect(() => {
    document.body.classList.toggle('noside', !isOpen);
  }, [isOpen]);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const by = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    const from = event.target as HTMLElement;
    if (!by || !from.classList.contains('item')) return;
    event.preventDefault();
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>('.item')];
    items[items.indexOf(from) + by]?.focus();
  };

  return (
    <aside id="side" inert={!isOpen} aria-label={CATEGORIES.find(({ id }) => id === category)!.name} onKeyDown={onKeyDown}>
      <List key={category} />
    </aside>
  );
}

const scrollPlaces = new Map<CategoryId, number>();

/** The part of a list that scrolls. It is where you left it when you come back to the category. */
export function SideScroll({ category, children }: { category: CategoryId; children: ReactNode }) {
  const element = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    element.current!.scrollTop = scrollPlaces.get(category) ?? 0;
  }, [category]);
  return (
    <div ref={element} className="scroll" onScroll={(event) => scrollPlaces.set(category, event.currentTarget.scrollTop)}>
      {children}
    </div>
  );
}

function SettingsList() {
  return (
    <>
      <div className="sidehead">
        <h2>Settings</h2>
      </div>
      <SideScroll category="settings">
        {SETTINGS.map(({ id, name, icon }) => (
          <SettingsItem key={id} id={id} name={name} icon={icon} />
        ))}
      </SideScroll>
    </>
  );
}

function SettingsItem({ id, name, icon }: { id: string; name: string; icon: IconName }) {
  const isShown = useIsShown('settings', id);
  const open = () => {
    openTab('settings', id);
    remember(`settings:${id}`);
  };
  return (
    <button type="button" className={cx('item', isShown && 'cur')} aria-current={isShown || undefined} onClick={open}>
      <Icon name={icon} />
      <span className="t">{name}</span>
    </button>
  );
}

/** Whether this is what the focused pane shows. */
export const useIsShown = (kind: string, about: string) =>
  useStore(workspace, ({ layout, tabs }) => {
    const active = tabs.find((tab) => tab.id === focusedPane(layout).active);
    return active?.kind === kind && active.about === about;
  });
