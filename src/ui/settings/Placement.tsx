import { ALWAYS_SHOWN } from '../../protocol/index.ts';
import { Field } from '../components/Field.tsx';
import { Icon } from '../components/Icon.tsx';
import { Switch } from '../components/Switch.tsx';
import { drawNow } from '../lib/focus.ts';
import { useStore } from '../lib/store.ts';
import { say, useCategories } from '../shell/state.ts';
import { layoutNow, ownLayout, place, useArrangement } from '../theme/arrangement.ts';
import type { Arrangement } from '../theme/layout.ts';

const DENSITIES: { density: Arrangement['density']; name: string }[] = [
  { density: 'compact', name: 'Compact' },
  { density: 'standard', name: 'Standard' },
  { density: 'roomy', name: 'Roomy' },
];

/** Where things are. A look can bring this too; what is chosen here comes first. */
export function Placement() {
  const { sidebar, density } = useArrangement();
  const hasOwn = useStore(ownLayout, (own) => Object.keys(own).length > 0);
  const hasLayout = useStore(layoutNow, (layout) => layout !== null);
  return (
    <>
      <Field label="Spacing">
        <div className="seg" role="group" aria-label="Spacing">
          {DENSITIES.map((one) => (
            <button key={one.density} type="button" aria-pressed={one.density === density} onClick={() => place({ density: one.density })}>
              {one.name}
            </button>
          ))}
        </div>
      </Field>
      <Field label="Sidebar">
        <div className="seg" role="group" aria-label="Side of the sidebar">
          {(['left', 'right'] as const).map((one) => (
            <button key={one} type="button" aria-pressed={one === sidebar} onClick={() => place({ sidebar: one })}>
              {one === 'left' ? 'Left' : 'Right'}
            </button>
          ))}
        </div>
      </Field>
      <Field label="Categories" hint="One that you hide is still in the command palette.">
        <Order />
      </Field>
      {hasOwn && hasLayout && (
        <button type="button" className="text own" onClick={() => ownLayout.set({})}>
          Use the layout of the theme
        </button>
      )}
    </>
  );
}

/** The icons at the left, from the top. */
function Order() {
  const movable = useCategories().all.filter(({ isLast }) => !isLast);
  const move = (from: number, by: 1 | -1) => {
    const { id, name } = movable[from]!;
    const rail = movable.map((one) => one.id);
    rail.splice(from, 1);
    rail.splice(from + by, 0, id);
    place({ rail });
    drawNow();
    // The row moved, and takes the focus along. At an end only the other way is left.
    const row = document.querySelector(`[data-row="${CSS.escape(id)}"]`);
    (row?.querySelector<HTMLElement>(`[data-by="${by}"]:not(:disabled)`) ?? row?.querySelector<HTMLElement>('button:not(:disabled)'))?.focus();
    say(`${name} is number ${from + by + 1} of ${movable.length}`);
  };
  const show = (id: string, isShown: boolean) => place({ hidden: movable.filter((one) => (one.id === id ? !isShown : one.isHidden)).map((one) => one.id) });
  return (
    <ul className="plainlist order">
      {movable.map(({ id, name, icon, isHidden }, at) => (
        <li key={id} data-row={id}>
          <Icon name={icon} />
          <span className="name">{name}</span>
          <button type="button" className="icon" data-by="-1" aria-label={`Move ${name} up`} data-tip="Up" disabled={at === 0} onClick={() => move(at, -1)}>
            <Icon name="arrow_upward" />
          </button>
          <button type="button" className="icon" data-by="1" aria-label={`Move ${name} down`} data-tip="Down" disabled={at === movable.length - 1} onClick={() => move(at, 1)}>
            <Icon name="arrow_downward" />
          </button>
          <span className="show">{ALWAYS_SHOWN.includes(id) ? <small className="dim">Always there</small> : <Switch isOn={!isHidden} label={`Show ${name}`} onChange={(isShown) => show(id, isShown)} />}</span>
        </li>
      ))}
    </ul>
  );
}
