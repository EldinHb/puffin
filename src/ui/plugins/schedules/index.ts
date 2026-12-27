import type { WindowPlugin } from '../../../plugin-api/index.ts';
import { focusInside } from '../../lib/focus.ts';
import { keptOf, onKept } from '../kept.ts';
import { readDraft } from './draft.ts';
import { ScheduleList } from './ScheduleList.tsx';
import { addSchedule, allSchedules, isEmpty, link, list, openSchedule, SCHEDULE, scheduleOf, whyNone } from './schedules.ts';
import { ScheduleTab } from './ScheduleTab.tsx';
import { atMoment, nameOf } from './words.ts';

/** As it is written now, also before it is saved. */
const titleOf = (id: string) => {
  const saved = scheduleOf(id);
  return nameOf((saved && readDraft(keptOf(SCHEDULE, id), saved)?.written) ?? saved ?? { name: '', text: '' });
};
const isUnsaved = (id: string) => keptOf(SCHEDULE, id) !== undefined;

// The palette finds them, and a new one opens, also before the user looked at the list. It is quiet while the plugin is off.
list.subscribe({}, () => {});

export const schedulesWindow: WindowPlugin = {
  id: 'schedules',
  sidebars: { schedules: ScheduleList },
  tabs: {
    schedule: {
      title: titleOf,
      exists: (id) => !allSchedules() || scheduleOf(id) !== undefined,
      mark: (id) => (isUnsaved(id) ? 'Not saved' : null),
      subscribe: (listener) => {
        const stops = [list.subscribe({}, listener), onKept(listener)];
        return () => stops.forEach((stop) => stop());
      },
      closed(id) {
        if (isUnsaved(id)) return `You closed ${titleOf(id)} without saving it.`;
        // Nothing was written in it, so there is nothing to keep in the list.
        if (isEmpty(id)) void link.call('remove', { scheduleId: id }).catch(() => {});
        return null;
      },
      View: ScheduleTab,
    },
  },
  commands: () => ({ new: { run: () => void addSchedule(), cannot: whyNone() } }),
  waitAnswers: ({ id: scheduleId, title }) => {
    const isOff = title !== 'Cannot start';
    return [{ text: isOff ? 'Leave it off' : 'Turn the schedule off', says: isOff ? 'Left off' : 'Turned off', run: () => link.call('turn', { scheduleId, isOn: false }) }];
  },
  find: (text) => {
    const words = text.toLowerCase().split(/\s+/).filter(Boolean);
    // An empty one has the same name as the command that goes to it.
    const found = (allSchedules() ?? []).filter(({ id }) => !isEmpty(id) && words.every((word) => titleOf(id).toLowerCase().includes(word)));
    return Promise.resolve(found.map((one) => ({ id: one.id, title: titleOf(one.id), sub: one.isOn && one.next ? `Next ${atMoment(one.next)}` : 'Off', icon: 'schedule', kind: 'Schedule', run: () => focusInside(openSchedule(one.id).id) })));
  },
};
