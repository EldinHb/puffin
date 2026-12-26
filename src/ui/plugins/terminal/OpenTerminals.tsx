import { useEffect } from 'react';
import { toProblem, type Place } from '../../../protocol/index.ts';
import { useEngine } from '../../client.ts';
import { Icon } from '../../components/Icon.tsx';
import { focusInside, focusTab } from '../../lib/focus.ts';
import { useHeld } from '../../lib/held.ts';
import { useStore } from '../../lib/store.ts';
import { openTab, workspace } from '../../panes/workspace.ts';
import { say, showSnack, sideHeld } from '../../shell/state.ts';
import { placeName } from '../where.ts';
import { all, end, TERMINAL } from './terminals.ts';

const ALL = {};

/**
 * The terminals that go on without a tab, also from before a restart. Gone when there are none.
 * While the pointer or the keyboard is in here nothing moves, or Stop could end another program than the user meant.
 */
export function OpenTerminals() {
  const { value } = all.use(ALL);
  const tabs = useStore(workspace, (now) => now.tabs);
  const going = (value?.terminals ?? []).filter(({ endedWith }) => endedWith === null);
  const open = going.filter(({ id }) => !tabs.some((tab) => tab.kind === TERMINAL && tab.about === id));
  const { rows, isHeld, hasEnded: isOver, held } = useHeld(open, going, focusTab);

  useEffect(() => {
    sideHeld.set(isHeld);
    return () => sideHeld.set(false);
  }, [isHeld]);

  if (!rows.length) return null;

  const stop = async (id: string, name: string) => {
    try {
      await end(id);
      say(`${name} is stopped`);
    } catch (error) {
      const { message, fix } = toProblem(error);
      showSnack([message, fix].filter(Boolean).join(' '));
    }
  };

  return (
    <section aria-label="Terminals without a tab" {...held}>
      <h3>Terminals without a tab</h3>
      {rows.map((row) => {
        const { id, program, place } = row;
        const name = program ?? 'Terminal';
        const hasEnded = value !== undefined && isOver(row);
        return (
          <div key={id} className="termrow">
            <button type="button" className="item" aria-disabled={hasEnded || undefined} onClick={() => !hasEnded && focusInside(openTab(TERMINAL, id).id)}>
              <Icon name="terminal" />
              <span className="t">{name}</span>
              {hasEnded ? <small>Ended</small> : <Where place={place} />}
            </button>
            <button
              type="button"
              className="icon"
              aria-disabled={hasEnded || undefined}
              aria-label={`Stop ${name}`}
              data-tip={hasEnded ? undefined : program ? `Stop ${name}` : 'Close this terminal'}
              onClick={() => !hasEnded && void stop(id, name)}
            >
              <Icon name="stop" filled />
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
