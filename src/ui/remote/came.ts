import { engineState, subscribe } from '../client.ts';
import { focusInside } from '../lib/focus.ts';
import { openTab } from '../panes/workspace.ts';
import { showSnack } from '../shell/state.ts';
import { isAdding } from './adding.ts';

/** Says in each window and on each device that a new one can use this Puffin, so that nobody comes in unseen. */
export function followNewDevices() {
  let known: Set<string> | null = null; // Those that were there when this started are not news.
  subscribe(() => {
    const { connection, remote } = engineState();
    if (connection !== 'online') return;
    const came = remote.devices.filter(({ id }) => known && !known.has(id) && id !== window.puffin.afar?.deviceId);
    known = new Set(remote.devices.map(({ id }) => id));
    if (isAdding.get()) return; // The dialog says it there.
    for (const { name } of came) {
      const text = `“${name}” can use this Puffin now`;
      showSnack(text, { name: 'Show the devices', label: 'Show', run: () => focusInside(openTab('settings', 'remote').id) });
      if (!document.hasFocus()) window.puffin.notify({ title: text, text: 'Is it not yours? Remove it in Settings, Remote.', opens: { settings: 'remote' } });
    }
  });
}
