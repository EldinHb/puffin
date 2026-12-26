import { toProblem, type Manifest, type Plugin } from '../../protocol/index.ts';
import { request } from '../client.ts';
import type { IconName } from '../icons/icons.ts';
import { iconNamed } from '../icons/named.ts';
import { focusInside } from '../lib/focus.ts';
import { openTab } from '../panes/workspace.ts';
import { canDraw } from '../plugins/registry.ts';
import { showSnack } from '../shell/state.ts';

export const PLUGIN = 'plugin';
/** What the tab is about in which one is added. No plugin can have this id. */
export const ADD = '+';

export const addPlugin = () => focusInside(openTab(PLUGIN, ADD).id);

export const iconOf = ({ theme, categories, tabs }: Manifest): IconName => (theme ? 'palette' : iconNamed(categories[0]?.icon ?? tabs[0]?.icon ?? ''));

/** In the order of the list. One of Puffin that this window has nothing for is left out. */
export function groupsOf(plugins: Plugin[]): { name: string; plugins: Plugin[] }[] {
  const isRemoved = ({ outside }: Plugin) => outside?.removed != null;
  return [
    { name: 'Added', plugins: plugins.filter((one) => one.outside && !isRemoved(one)) },
    { name: 'Comes with Puffin', plugins: plugins.filter((one) => !one.outside && (canDraw(one) || one.manifest.theme)) },
    { name: 'Removed', plugins: plugins.filter(isRemoved) },
  ].filter((group) => group.plugins.length > 0);
}

export async function turn({ id }: Plugin, isOn: boolean) {
  try {
    await request('setPlugin', { pluginId: id, isOn });
  } catch (error) {
    showSnack(toProblem(error).message);
  }
}
