import type { Plugin } from '../../protocol/index.ts';
import { useEngine } from '../client.ts';
import { Icon } from '../components/Icon.tsx';
import { cx, plural } from '../lib/text.ts';
import { openTab } from '../panes/workspace.ts';
import { SideScroll, useIsShown } from '../shell/Sidebar.tsx';
import { addPlugin, groupsOf, iconOf, PLUGIN } from './manage.ts';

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

function Row({ plugin: { id, manifest, isOn, outside } }: { plugin: Plugin }) {
  const isShown = useIsShown(PLUGIN, id);
  const says = outside?.removed ? `${plural(outside.removed.daysLeft, 'day')} left` : outside?.problem ? 'Does not run' : isOn ? '' : 'Off';
  return (
    <button type="button" className={cx('item', isShown && 'cur')} aria-current={isShown || undefined} onClick={() => openTab(PLUGIN, id)}>
      <Icon name={iconOf(manifest)} />
      <span className="t">{manifest.name}</span>
      {(outside?.problem ?? outside?.stopped) && !outside.removed && <Icon name="error" className="problem" />}
      {says && <small>{says}</small>}
    </button>
  );
}
