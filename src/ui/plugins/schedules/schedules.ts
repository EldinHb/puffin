import type { schedules as contract, Schedule } from '../../../plugins/schedules/contract.ts';
import { toProblem } from '../../../protocol/index.ts';
import { lastChoice } from '../../chat/drafts.ts';
import { engineState } from '../../client.ts';
import { focusInside } from '../../lib/focus.ts';
import { close, findNearby, findTab, openTab } from '../../panes/workspace.ts';
import { showSnack } from '../../shell/state.ts';
import { keepFor, keptOf } from '../kept.ts';
import { linkTo, sharedTopic } from '../link.ts';
import { newSchedule } from './draft.ts';
import { nameOf } from './words.ts';

export const link = linkTo<typeof contract>('schedules');
export const list = sharedTopic(link, 'list');
export const runs = sharedTopic(link, 'runs');

export const SCHEDULE = 'schedules.schedule';

/** Null before the engine told them. */
export const allSchedules = (): Schedule[] | null => list.seen({}).value?.schedules ?? null;
export const scheduleOf = (id: string) => allSchedules()?.find((one) => one.id === id);

export const openSchedule = (id: string) => openTab(SCHEDULE, id);

export const whyNone = () => {
  const { projects, agents } = engineState();
  if (!projects.length) return 'First open a project folder, in a new chat.';
  return agents.some(({ modes }) => modes.length) ? null : 'There is no agent yet that can do this.';
};

/** Nothing was written in it, saved or not. */
export function isEmpty(id: string) {
  const one = scheduleOf(id);
  return one !== undefined && !one.name && !one.text && !one.lastRun && keptOf(SCHEDULE, id) === undefined;
}

/** It is there at once, and off, so that nothing runs before the user says so. */
export async function addSchedule() {
  const empty = findNearby(SCHEDULE, isEmpty);
  if (empty) return void focusInside(openSchedule(empty.about!).id);
  const written = newSchedule(engineState(), lastChoice.get());
  if (!written) return showSnack(whyNone() ?? 'There is no agent yet that can do this.');
  try {
    const { scheduleId } = await link.call('save', written);
    focusInside(openSchedule(scheduleId).id);
  } catch (error) {
    const { message, fix } = toProblem(error); // Such as a folder without git, where there is no copy to work in.
    showSnack([message, fix].filter(Boolean).join(' '));
  }
}

export async function removeSchedule(schedule: Schedule, leave: () => void) {
  const { id } = schedule;
  try {
    await link.call('remove', { scheduleId: id });
  } catch (error) {
    return showSnack(toProblem(error).message);
  }
  const tab = findTab(SCHEDULE, id);
  if (tab) close(tab.id);
  keepFor(SCHEDULE, id, undefined);
  leave();
  const bringBack = async () => {
    try {
      await link.call('undoRemove', { scheduleId: id });
      focusInside(openSchedule(id).id);
    } catch (error) {
      showSnack(toProblem(error).message);
    }
  };
  showSnack(`Deleted “${nameOf(schedule)}”. Its chats are still there.`, { name: `Bring back “${nameOf(schedule)}”`, run: () => void bringBack() });
}
