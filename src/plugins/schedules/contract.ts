import { z } from 'zod';
import { contract } from '../../plugin-api/index.ts';
import { Manifest, Problem } from '../../protocol/index.ts';

export const manifest = Manifest.parse({
  id: 'schedules', name: 'Schedules', description: 'Starts a chat at a set time.', version: '1', api: 1, permissions: [],
  categories: [{ id: 'schedules', name: 'Schedules', icon: 'schedule', order: 50 }],
  tabs: [{ id: 'schedule', name: 'Schedule', icon: 'schedule' }],
  commands: [{ id: 'new', name: 'New schedule', icon: 'schedule', also: 'repeat every day later cron' }],
});

/** Say this before the user chooses Full access for a schedule. `save` then wants `agreesToFull`. */
export const FULL_ACCESS = 'It will do anything without asking while nobody looks, also push, post under your name and change files outside its copy.';

const id = z.string().min(1);
const Time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Write the time as 09:00.');
/** 1 is Monday, 7 is Sunday. */
const Days = z.array(z.number().int().min(1).max(7)).min(1, 'Choose a day.').max(7);
/** A date and time as the clock on the wall shows it, such as `2026-12-25T09:00`. It has no time zone: it is where the user is. */
export const Moment = z.string().regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d$/);
export type Moment = z.infer<typeof Moment>;

export const When = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('days'), days: Days, time: Time }),
  /** Counts from `from`, or from midnight, and begins again each day. `to` counts too, and can be after midnight. */
  z.strictObject({ kind: z.literal('hours'), every: z.number().int().min(1).max(23), between: z.strictObject({ from: Time, to: Time }).nullable(), days: Days }),
  /** In a month without this day: its last day. */
  z.strictObject({ kind: z.literal('month'), day: z.number().int().min(1).max(31), time: Time }),
  z.strictObject({ kind: z.literal('once'), date: z.iso.date('Choose a date.'), time: Time }),
]);
export type When = z.infer<typeof When>;

const written = {
  name: z.string().trim().max(200),
  /** What the agent gets, as in a chat. Can be empty while the schedule is off. */
  text: z.string().max(1_000_000),
  projectId: id,
  agentId: id,
  modelId: id,
  effortId: id.nullable(),
  /** Begin a new schedule at "edits", and not at what the project or the last chat had. */
  modeId: id,
  /** In dollars, for each run. */
  limit: z.number().positive().nullable(),
  when: When,
};

/** Why a run that is due did not start yet. */
export const Waits = z.discriminatedUnion('kind', [
  /** The run before it still works, or waits for the user (`isAsking`). */
  z.object({ kind: z.literal('run'), chatId: id, isAsking: z.boolean() }),
  z.object({ kind: z.literal('problem'), problem: Problem, since: z.number() }),
  /** It starts by itself in a moment: the computer just woke up, or other runs are busy. */
  z.object({ kind: z.literal('soon') }),
]);
export type Waits = z.infer<typeof Waits>;

export const Run = z.object({
  id,
  /** Null when the user started it with `runNow`. */
  meantFor: Moment.nullable(),
  startedAt: z.number(),
  /** How it goes is the status of this chat, as everywhere. The chat can be removed by now. */
  chatId: id,
});
export type Run = z.infer<typeof Run>;

export const Schedule = z.object({
  id,
  ...written,
  isOn: z.boolean(),
  /** `when` in words, such as “Weekdays at 09:00”. */
  words: z.string(),
  /** The next time from now. Null when it is off, or was for once. */
  next: Moment.nullable(),
  /** A run whose time has come and that did not start yet. There is never more than one. */
  due: z.object({ meantFor: Moment, waits: Waits }).nullable(),
  /** Puffin turned it off, and this is why. Gone when the user turns it on or saves it. */
  offBecause: z.string().nullable(),
  /** Mark it, and Schedules in the rail, for as long as this is true. */
  needsUser: z.boolean(),
  lastRun: Run.nullable(),
});
export type Schedule = z.infer<typeof Schedule>;

const one = z.strictObject({ scheduleId: id });

/** Only the user makes or changes a schedule: no agent and no other plugin gets any of this. */
export const schedules = contract({
  calls: {
    /** What this would do, for a form that is not saved yet. */
    preview: { permission: null, params: z.strictObject({ when: When }), result: z.object({ words: z.string(), next: z.array(Moment) }) },
    /** Without `scheduleId` it makes one, which is off. With another `when`, times before now do not count any more. */
    save: { permission: null, params: z.strictObject({ scheduleId: id.optional(), ...written, /** After `FULL_ACCESS` was on the screen. */ agreesToFull: z.literal(true).optional() }), result: z.object({ scheduleId: id }) },
    turn: { permission: null, params: one.extend({ isOn: z.boolean() }), result: z.object({}) },
    /** Also while it is off. Refused while its last run is not over. */
    runNow: { permission: null, params: one, result: z.object({ chatId: id }) },
    /** Its chats stay. For a day `undoRemove` brings it back. */
    remove: { permission: null, params: one, result: z.object({}) },
    undoRemove: { permission: null, params: one, result: z.object({}) },
  },
  topics: {
    list: { permission: null, params: z.strictObject({}), value: z.object({ schedules: z.array(Schedule) }) },
    /** The newest first. */
    runs: { permission: null, params: one, value: z.object({ runs: z.array(Run) }) },
  },
});
