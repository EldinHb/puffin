import type { TabType, WindowPlugin } from '../../plugin-api/index.ts';
import type { ClientState, Plugin } from '../../protocol/index.ts';
import { engineState } from '../client.ts';
import type { IconName } from '../icons/icons.ts';
import { iconNamed } from '../icons/named.ts';

// The plugins of the window. What is drawn of them comes from their manifest and stops when they are off.

const halves = new Map<string, WindowPlugin>();

/** Once, before anything is drawn. This file imports none of them, so that they can use all of the window. */
export function addPlugins(...plugins: WindowPlugin[]) {
  for (const one of plugins) halves.set(one.id, one);
}

let ofOutside: (plugin: Plugin) => WindowPlugin | undefined = () => undefined;
/** What makes the half of a plugin from outside, from its manifest. It has to give the same one for the same version. */
export const drawOutside = (make: typeof ofOutside) => (ofOutside = make);

/**
 * Whether a panel of this plugin may be drawn here. On the computer of the engine always. In the browser of another device its code runs there, so
 * only when the user switched that on for it. All that Puffin draws of a plugin itself, such as badges, lines and themes, needs no such question.
 */
export const showsPanels = ({ outside }: Pick<Plugin, 'outside'>) => !outside || globalThis.window?.puffin?.bare !== 'afar' || outside.isDrawnAfar;

export const hasPanels = ({ manifest: { tabs, categories, replaces } }: Pick<Plugin, 'manifest'>) => [...tabs, ...categories, ...replaces].some((one) => one.panel);

const halfOf = (plugin: Plugin) => (plugin.outside ? ofOutside(plugin) : halves.get(plugin.id));

export interface PluginInUse extends Plugin {
  half: WindowPlugin;
}

/** Whether this window has screens for it. */
export const canDraw = ({ id }: Plugin) => halves.has(id);

/** Those that are on, and that this window can draw. */
export const pluginsOn = ({ plugins }: Pick<ClientState, 'plugins'> = engineState()): PluginInUse[] =>
  plugins.flatMap((one) => {
    const half = halfOf(one);
    return one.isOn && half ? [{ ...one, half }] : [];
  });

/** Categories and types of tabs of plugins are named "<plugin>.<id>". */
export const nameIn = (pluginId: string, id: string) => `${pluginId}.${id}`;

/** The type behind a kind of tab, while its plugin is on. */
export function tabTypeOf(kind: string, state: Pick<ClientState, 'plugins'> = engineState()): { type: TabType; icon: IconName } | null {
  const [pluginId, id] = kind.split('.') as [string, string | undefined];
  const plugin = state.plugins.find((one) => one.id === pluginId && one.isOn);
  const about = plugin?.manifest.tabs.find((tab) => tab.id === id);
  const type = id && plugin && halfOf(plugin)?.tabs[id];
  return about && type ? { type, icon: iconNamed(about.icon) } : null;
}
