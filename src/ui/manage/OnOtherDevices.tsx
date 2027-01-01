import { useEffect, useId, useRef } from 'react';
import { toProblem, type Plugin } from '../../protocol/index.ts';
import { Notice } from '../chat/Notice.tsx';
import { request } from '../client.ts';
import { Switch } from '../components/Switch.tsx';
import { useProblem } from '../lib/problems.ts';
import { createStore, useStore } from '../lib/store.ts';
import { focusInside } from '../lib/focus.ts';
import { openTab } from '../panes/workspace.ts';
import { PLUGIN } from './manage.ts';

/** The plugin whose switch the user asked for, from where its panel would be. */
const wanted = createStore<string | null>(null);

/** Opens the page of a plugin at the switch that lets its panels show on other devices. */
export function goToSwitch(pluginId: string) {
  wanted.set(pluginId);
  focusInside(openTab(PLUGIN, pluginId).id);
}

/** Whether its panels also run in the browser of the user's other devices. Only the user chooses. */
export function OnOtherDevices({ plugin: { id: pluginId, outside } }: { plugin: Plugin }) {
  const [problem, setProblem] = useProblem();
  const row = useRef<HTMLDivElement>(null);
  const about = useId();
  const isAskedFor = useStore(wanted) === pluginId;
  const { hash, isDrawnAfar, isAfarLapsed } = outside!;
  useEffect(() => {
    if (!isAskedFor) return;
    // After the tab took the focus for its page.
    const frame = requestAnimationFrame(() => {
      row.current!.querySelector<HTMLElement>('[role=switch]')!.focus();
      row.current!.scrollIntoView({ block: 'nearest' });
      wanted.set(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [isAskedFor]);
  const set = (next: boolean) => {
    setProblem(null);
    request('setPluginAfar', { pluginId, hash, isDrawnAfar: next }).catch((error: unknown) => setProblem(toProblem(error)));
  };
  return (
    <>
      <div ref={row} className="setting">
        <span>
          Show on your other devices
          <small id={about} className="dim">
            Its panels then run in the browser there. Only turn this on for a plugin that you trust: a bad one could read what you type in Puffin on that device, and send it out from some browsers, such as Safari.
          </small>
        </span>
        <Switch isOn={isDrawnAfar} label="Show on your other devices" describedBy={about} onChange={set} />
      </div>
      {isAfarLapsed && <p className="dim">An update changed what it may do or what it says, so this was turned off.</p>}
      {problem && <Notice problem={problem} />}
    </>
  );
}
