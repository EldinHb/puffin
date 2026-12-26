import { Panel, type Origin } from './Panel.tsx';
import { takeBack, type StandIn } from './stand-ins.ts';

/** A panel in the place of a screen of Puffin, with the way back in its bar. */
export function StandInPanel({ standIn: { plugin, file, screen }, origin, isInView, isBeside }: { standIn: StandIn; origin: Origin; isInView: boolean; isBeside?: boolean }) {
  return (
    <Panel plugin={plugin} file={file} origin={origin} isInView={isInView} isBeside={isBeside}>
      <button type="button" className="text" onClick={() => takeBack(screen)}>
        Use Puffin’s own
      </button>
    </Panel>
  );
}
