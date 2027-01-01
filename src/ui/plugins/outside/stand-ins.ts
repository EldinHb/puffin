import { SCREENS, type Plugin, type Screen } from '../../../protocol/index.ts';
import { useEngine } from '../../client.ts';
import { isRecord } from '../../lib/check.ts';
import { savedStore } from '../../lib/saved.ts';
import { useStore } from '../../lib/store.ts';
import { isDrawnHere } from '../registry.ts';

// Which screens of Puffin the user gave to a plugin. Only the user does that, and one click gives a screen back.

/** The id of the plugin, by screen. Of one that is off too: it counts again when that is back. */
export const standIns = savedStore<Partial<Record<Screen, string>>>('stand-ins', {}, (saved) =>
  isRecord(saved) ? Object.fromEntries(SCREENS.flatMap((screen) => (typeof saved[screen] === 'string' ? [[screen, saved[screen]]] : []))) : null,
);

export const giveScreen = (screen: Screen, pluginId: string) => standIns.set((now) => ({ ...now, [screen]: pluginId }));
export const takeBack = (screen: Screen) => standIns.set((now) => Object.fromEntries(Object.entries(now).filter(([one]) => one !== screen)));

export interface StandIn {
  plugin: Plugin;
  file: string;
  screen: Screen;
}

/** What is in the place of this screen now. */
export function useStandIn(screen: Screen | undefined): StandIn | null {
  const pluginId = useStore(standIns, (all) => screen && all[screen]);
  const plugin = useEngine(({ plugins }) => (pluginId ? plugins.find(({ id, isOn, outside }) => id === pluginId && isOn && outside && isDrawnHere({ outside })) : undefined));
  const file = plugin?.manifest.replaces.find((one) => one.screen === screen)?.panel;
  return plugin && file && screen ? { plugin, file, screen } : null;
}

/** The categories and the type of tab that a plugin can stand in for, by their name. */
export const SCREEN_OF: Record<string, Screen> = { 'files.files': 'files', 'search.search': 'search', 'git.git': 'git', 'board.board': 'board' };
