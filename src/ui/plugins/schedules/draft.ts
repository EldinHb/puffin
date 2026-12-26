import { schedules, When } from '../../../plugins/schedules/contract.ts';
import type { CallParams } from '../../../plugin-api/index.ts';
import { repositoriesOf, type Agent, type ClientState, type Project } from '../../../protocol/index.ts';
import { NO_CHOICE, resolve, type Choice } from '../../chat/drafts.ts';
import { modesFor } from '../../chat/modes.ts';
import { isRecord } from '../../lib/check.ts';
import { ownProjects } from '../../lib/places.ts';

// What the form of a schedule holds until it is saved.

export type Written = Omit<CallParams<typeof schedules, 'save'>, 'scheduleId' | 'agreesToFull'>;

export const writtenOf = ({ name, text, projectId, agentId, modelId, effortId, modeId, limit, when }: Written): Written => ({ name, text, projectId, agentId, modelId, effortId, modeId, limit, when });

export const isSame = (one: Written, other: Written) => JSON.stringify(writtenOf(one)) === JSON.stringify(writtenOf(other));

const WEEKDAYS = [1, 2, 3, 4, 5];
const EVERY_DAY = [...WEEKDAYS, 6, 7];

/** The same time in another rhythm, as far as it has one. */
export function whenAs(kind: When['kind'], now: When, tomorrow: string): When {
  if (kind === now.kind) return now;
  const time = 'time' in now ? now.time : '09:00';
  const days = 'days' in now ? now.days : EVERY_DAY;
  switch (kind) {
    case 'days':
      return { kind, days, time };
    case 'hours':
      return { kind, every: 2, between: null, days };
    case 'month':
      return { kind, day: 1, time };
    case 'once':
      return { kind, date: tomorrow, time };
  }
}

/** Null keeps the last one: a schedule without days never runs. */
export function toggleDay(days: number[], day: number): number[] | null {
  if (!days.includes(day)) return [...days, day].sort();
  return days.length > 1 ? days.filter((one) => one !== day) : null;
}

/** What is wrong with a time that is not written out yet, or null. */
export const whenProblem = (when: When): string | null => When.safeParse(when).error?.issues[0]?.message ?? null;

/**
 * The mode to begin with. Never the one of the project or the last chat: nobody looks when it runs.
 * Without "edits" it is the first one that is not full access.
 */
export function carefulMode(agent: Agent, modelId: string): string | null {
  const can = modesFor(agent, modelId).filter(({ kind, cannot }) => kind !== 'full' && !cannot);
  return (can.find(({ kind }) => kind === 'edits') ?? can[0])?.id ?? null;
}

type Has = Pick<ClientState, 'projects' | 'agents'>;
type Repositories = Pick<ClientState, 'repositories'>;

/** Why a schedule cannot work in this project, as far as it was seen last. Saving looks again. */
export function whyNoCopy(state: Repositories, project: Project): string | null {
  const problem = repositoriesOf(state, project).find(({ noWorktrees }) => noWorktrees)?.noWorktrees;
  if (!problem) return null;
  return problem.code === 'no-commits' ? 'Has no commit yet' : 'Not in a git repository';
}

/**
 * With what the user chose last for a chat, but not its mode and limit, and rather in a project that can
 * have copies. Null when there is nothing to work with yet.
 */
export function newSchedule(has: Has & Repositories, last: Choice): Written | null {
  const { project: lastProject, agent, model, effortId } = resolve(has, { ...last, modeId: null, stop: null });
  const canCopy = (one: Project) => !whyNoCopy(has, one);
  const project = lastProject && !canCopy(lastProject) ? (ownProjects(has.projects).findLast(canCopy) ?? lastProject) : lastProject;
  const modeId = agent && model && carefulMode(agent, model.id);
  if (!project || !modeId) return null;
  return { name: '', text: '', projectId: project.id, agentId: agent.id, modelId: model.id, effortId, modeId, limit: null, when: { kind: 'days', days: WEEKDAYS, time: '09:00' } };
}

/** Another agent or model, with what it has of the rest. */
export function withAgent(now: Written, has: Has, change: Partial<Pick<Written, 'agentId' | 'modelId'>>): Written {
  const agentId = change.agentId ?? now.agentId;
  const { agent, model, effortId } = resolve(has, { ...NO_CHOICE, agentId, modelId: change.modelId ?? null, effortId: agentId === now.agentId ? now.effortId : null });
  if (!agent || !model) return { ...now, agentId };
  const keepsMode = agentId === now.agentId && modesFor(agent, model.id).some(({ id, cannot }) => id === now.modeId && !cannot);
  return { ...now, agentId, modelId: model.id, effortId, modeId: keepsMode ? now.modeId : (carefulMode(agent, model.id) ?? now.modeId) };
}

/** The yes to full access is for this project and this agent. With another one it is asked again. */
export const hasAgreed = (saved: Written, now: Written, modeId: string) => saved.modeId === modeId && saved.projectId === now.projectId && saved.agentId === now.agentId;

export interface Draft {
  written: Written;
  /** The user read what full access can do. */
  agreesToFull: boolean;
}

/** What was kept over a restart. A time that was half typed is again the one that was saved. */
export function readDraft(kept: unknown, saved: Written): Draft | null {
  if (!isRecord(kept) || !isRecord(kept.written)) return null;
  const when = When.safeParse(kept.written.when).data ?? saved.when;
  const written = schedules.calls.save.params.safeParse({ ...kept.written, when }).data;
  return written ? { written: writtenOf(written), agreesToFull: kept.agreesToFull === true } : null;
}
