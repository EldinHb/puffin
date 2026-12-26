import type { ChatState, Program } from '../../protocol/index.ts';

// What agents left running, such as a development server.

export interface Running extends Program {
  /** The worker of the team that started it. Null for the agent of the chat itself. */
  by: string | null;
}

/** Of a chat and of its whole team, oldest first. */
export function programsOf({ programs = [], team }: Pick<ChatState, 'programs' | 'team'>): Running[] {
  const own = programs.map((one): Running => ({ ...one, by: null }));
  const others = (team?.workers ?? []).flatMap((worker) => (worker.programs ?? []).map((one): Running => ({ ...one, by: worker.chat.title })));
  return others.length ? [...own, ...others].sort((a, b) => a.startedAt - b.startedAt) : own;
}

export const programCount = ({ programs, team }: Pick<ChatState, 'programs' | 'team'>) => (programs?.length ?? 0) + (team?.workers.reduce((sum, worker) => sum + (worker.programs?.length ?? 0), 0) ?? 0);

export const howMany = (count: number) => (count === 1 ? 'A program is running' : `${count} programs are running`);

/** "since 14:05", with the day when that was another one. */
export function since(time: number): string {
  const at = new Date(time);
  const clock = at.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  return `since ${at.toDateString() === new Date().toDateString() ? '' : `${at.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}, `}${clock}`;
}
