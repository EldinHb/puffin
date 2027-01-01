import { useMemo } from 'react';
import type { Plugin } from '../../protocol/index.ts';
import { useEngine } from '../client.ts';
import { Icon } from '../components/Icon.tsx';
import { cx, plural } from '../lib/text.ts';
import { openTab } from '../panes/workspace.ts';
import { ChatRow } from '../shell/ChatList.tsx';
import { SideScroll, useIsShown } from '../shell/Sidebar.tsx';
import { openPluginStart } from '../chat/actions.ts';
import { openMaking } from '../studio/studio.ts';
import { needsAccount } from './AccountOf.tsx';
import { needsKey } from './KeyOf.tsx';
import { addPlugin, groupsOf, iconOf, PLUGIN } from './manage.ts';
import { hasPanels, showsPanels } from '../plugins/registry.ts';

export function PluginList() {
  const plugins = useEngine((state) => state.plugins);
  return (
    <>
      <div className="sidehead">
        <h2>Plugins</h2>
        <button type="button" className="tonal" aria-label="Add a plugin" onClick={addPlugin}>
          <Icon name="add" />
          Add
        </button>
      </div>
      <SideScroll category="plugins">
        <Studio />
        {groupsOf(plugins).map((group) => (
          <section key={group.name} aria-label={group.name}>
            <h3>{group.name}</h3>
            {group.plugins.map((one) => (
              <Row key={one.id} plugin={one} />
            ))}
          </section>
        ))}
      </SideScroll>
    </>
  );
}

/** The chats in which plugins are made. */
function Studio() {
  const projects = useEngine((state) => state.projects);
  const chats = useEngine((state) => state.chats);
  const making = useMemo(() => {
    const own = projects.filter(({ studio }) => studio);
    const ids = new Set(own.map(({ id }) => id));
    const all = [...chats.values()].map(({ chat }) => chat).filter(({ projectId }) => ids.has(projectId));
    return { chats: all.sort((a, b) => b.updatedAt - a.updatedAt).map(({ id }) => id), without: own.filter(({ id }) => !all.some(({ projectId }) => projectId === id)) };
  }, [projects, chats]);
  return (
    <section aria-label="Plugin Studio">
      <h3>Plugin Studio</h3>
      <button type="button" className="item" onClick={() => openPluginStart()}>
        <Icon name="add" />
        <span className="t">Make a plugin</span>
      </button>
      {making.chats.map((chatId) => (
        <ChatRow key={chatId} chatId={chatId} />
      ))}
      {making.without.map(({ id, name }) => (
        <button key={id} type="button" className="item" onClick={() => openMaking(id)}>
          <span className="t">{name}</span>
          <small>No chat</small>
        </button>
      ))}
      {!making.chats.length && !making.without.length && <p className="dim pad">Say what you want, and an agent makes it for you.</p>}
    </section>
  );
}

function Row({ plugin }: { plugin: Plugin }) {
  const { id, manifest, isOn, outside } = plugin;
  const isShown = useIsShown(PLUGIN, id);
  const says = outside?.removed ? `${plural(outside.removed.daysLeft, 'day')} left` : outside?.problem ? 'Does not run'  : !isOn ? 'Off' : hasPanels(plugin) && !showsPanels(plugin) ? 'Not drawn here' : needsKey(plugin) ? 'Needs a key' : needsAccount(plugin) ? 'Needs a sign-in' : '';
  return (
    <button type="button" className={cx('item', isShown && 'cur')} aria-current={isShown || undefined} onClick={() => openTab(PLUGIN, id)}>
      <Icon name={iconOf(manifest)} />
      <span className="t">{manifest.name}</span>
      {(outside?.problem ?? outside?.stopped) && !outside.removed && <Icon name="error" className="problem" />}
      {says && <small>{says}</small>}
    </button>
  );
}
