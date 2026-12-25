import { useRef, useState } from 'react';
import { toProblem, type Plugin } from '../../protocol/index.ts';
import { request, useEngine } from '../client.ts';
import { Icon } from '../components/Icon.tsx';
import { Switch } from '../components/Switch.tsx';
import { listed } from '../lib/text.ts';
import { canDraw, iconNamed } from '../plugins/registry.ts';
import { Confirm } from '../shell/Confirm.tsx';
import { showSnack } from '../shell/state.ts';

async function turn({ id }: Plugin, isOn: boolean) {
  try {
    await request('setPlugin', { pluginId: id, isOn });
  } catch (error) {
    showSnack(toProblem(error).message);
  }
}

/** Every tool can be turned off, and then nothing of it is on the screen. */
export function Plugins() {
  const plugins = useEngine((state) => state.plugins);
  const [asked, setAsked] = useState<Plugin | null>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  return (
    <>
      <h2>Plugins</h2>
      <p className="dim">These come with Puffin. When one is off, nothing of it shows. What it kept is there again when you turn it on.</p>
      <ul className="plugins">
        {plugins.filter(canDraw).map((plugin) => {
          const { id, manifest, isOn, running } = plugin;
          return (
            <li key={id}>
              <Icon name={iconNamed(manifest.categories[0]?.icon ?? manifest.tabs[0]?.icon ?? '')} />
              <span>
                <b>{manifest.name}</b>
                <small>{manifest.description}</small>
              </span>
              <Switch isOn={isOn} label={manifest.name} onChange={(next) => (!next && running.length ? setAsked(plugin) : void turn(plugin, next))} />
            </li>
          );
        })}
      </ul>
      {asked && (
        <Confirm
          title={`Turn off ${asked.manifest.name}?`}
          safe={cancel}
          onClose={() => setAsked(null)}
          buttons={
            <>
              <button ref={cancel} type="button" className="text" onClick={() => setAsked(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="filled"
                onClick={() => {
                  setAsked(null);
                  void turn(asked, false);
                }}
              >
                Turn off
              </button>
            </>
          }
        >
          <p>This stops {listed(asked.running)}.</p>
        </Confirm>
      )}
    </>
  );
}
