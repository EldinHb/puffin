import { useRef } from 'react';
import { toProblem, type Place } from '../../../protocol/index.ts';
import { useEngine } from '../../client.ts';
import { Icon } from '../../components/Icon.tsx';
import { drawNow, focusInside, focusTab } from '../../lib/focus.ts';
import { useStore } from '../../lib/store.ts';
import { openTab, workspace } from '../../panes/workspace.ts';
import { say, showSnack } from '../../shell/state.ts';
import { placeName } from '../where.ts';
import { all, end, TERMINAL } from './terminals.ts';

const ALL = {};

/** The terminals that go on without a tab, also from before a restart. Gone when there are none. */
export function OpenTerminals() {
  const { value } = all.use(ALL);
  const tabs = useStore(workspace, (now) => now.tabs);
  const list = useRef<HTMLElement>(null);
  const open = (value?.terminals ?? []).filter(({ id, endedWith }) => endedWith === null && !tabs.some((tab) => tab.kind === TERMINAL && tab.about === id));
  if (!open.length) return null;

  const stop = async (id: string, name: string) => {
    try {
      await end(id);
      say(`${name} is stopped`);
      drawNow();
      // The button that had the focus is gone.
      if (document.activeElement !== document.body) return;
      const next = list.current?.querySelector('button');
      if (next) next.focus();
      else focusTab();
    } catch (error) {
      const { message, fix } = toProblem(error);
      showSnack([message, fix].filter(Boolean).join(' '));
    }
  };

  return (
    <section ref={list} aria-label="Terminals without a tab">
      <h3>Terminals without a tab</h3>
      {open.map(({ id, program, place }) => {
        const name = program ?? 'Terminal';
        return (
          <div key={id} className="termrow">
            <button type="button" className="item" onClick={() => focusInside(openTab(TERMINAL, id).id)}>
              <Icon name="terminal" />
              <span className="t">{name}</span>
              <Where place={place} />
            </button>
            <button type="button" className="icon" aria-label={`Stop ${name}`} data-tip={program ? `Stop ${name}` : 'Close this terminal'} onClick={() => void stop(id, name)}>
              <Icon name="stop" />
            </button>
          </div>
        );
      })}
    </section>
  );
}

/** Other projects can have one too, so the folder has its name here. */
function Where({ place }: { place: Place }) {
  const text = useEngine((state) => (place.kind === 'own' ? state.repositories.find(({ id }) => id === place.repositoryId)?.name : undefined) ?? placeName(place, state));
  return <small>{text}</small>;
}
