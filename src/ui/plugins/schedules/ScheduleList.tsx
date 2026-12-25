import type { Schedule } from '../../../plugins/schedules/contract.ts';
import { Icon } from '../../components/Icon.tsx';
import { cx } from '../../lib/text.ts';
import { SideScroll, useIsShown } from '../../shell/Sidebar.tsx';
import { Slow, Refused } from '../Refused.tsx';
import { addSchedule, list, openSchedule, SCHEDULE } from './schedules.ts';
import { nameOf, shortMoment } from './words.ts';

export function ScheduleList() {
  const { value, state } = list.use({});
  return (
    <>
      <div className="sidehead">
        <h2>Schedules</h2>
        <button type="button" className="tonal" aria-label="New schedule" onClick={() => void addSchedule()}>
          <Icon name="add" />
          New
        </button>
      </div>
      <SideScroll category="schedules">
        {value?.schedules.map((one) => <Row key={one.id} schedule={one} />)}
        {value?.schedules.length === 0 && <p className="dim pad">A schedule starts a chat at a set time.</p>}
        {!value && (state?.is === 'refused' ? <Refused problem={state.problem} /> : <Slow text="Looking for your schedules…" />)}
      </SideScroll>
    </>
  );
}

/** Why it needs the user, in a word or two. */
function needOf({ offBecause, due }: Schedule): string {
  if (offBecause) return 'Turned off';
  return due?.waits.kind === 'run' ? 'Waits for you' : 'Cannot start';
}

function Row({ schedule }: { schedule: Schedule }) {
  const { id, isOn, next, due, needsUser } = schedule;
  const isShown = useIsShown(SCHEDULE, id);
  const sub = needsUser ? needOf(schedule) : due ? 'Waits' : isOn && next ? shortMoment(next) : 'Off';
  return (
    <button type="button" className={cx('item', isShown && 'cur')} aria-current={isShown || undefined} onClick={() => openSchedule(id)}>
      <span className="t">{nameOf(schedule)}</span>
      {needsUser && <Icon name="error" className="problem" />}
      <small>{sub}</small>
    </button>
  );
}
