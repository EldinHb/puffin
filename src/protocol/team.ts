import type { Problem } from './problem.ts';
import type { Agent, AgentMode, AgentModel, ResultItem, Task, WorkerMode } from './records.ts';
import { teamAsks, type ChatState } from './state.ts';
import { resultStatus, waitWords, type Status } from './status.ts';

/** The columns of the board, in order. */
export type Column = 'plan' | 'build' | 'check' | 'finish';
export const COLUMNS: { id: Column; name: string }[] = [
  { id: 'plan', name: 'Plan' },
  { id: 'build', name: 'Build' },
  { id: 'check', name: 'Check' },
  { id: 'finish', name: 'Finish' },
];

export type TaskStatus = Status & { column: Column };

/** The team stopped because a task waits for its agent, and nobody else works. Then `letOtherDo` lets it go on. */
export const stoppedForAgent = (problem: Problem | null) => problem?.code === 'agent-at-limit' || problem?.code === 'agent-unavailable';

const NOT_BEGUN = { column: 'plan', state: 'new', icon: 'new' } as const;
const DONE = { column: 'finish', state: 'done', icon: 'done' } as const;

/**
 * The only place that decides in which column a task is and what it says. It looks at what the engine
 * saw. `chat` is the chat of the lead.
 */
export function taskStatus(chat: ChatState, task: Task): TaskStatus {
  const { tasks, workers } = chat.team!;
  const isStopped = chat.chat.team?.state === 'stopped';
  const worker = workers.find((one) => one.chat.id === task.workerId);
  const isAtIt = worker?.chat.lead?.taskId === task.id;
  const turn = isAtIt ? worker?.turns.at(-1) : undefined;

  if (task.takenInAt !== null) {
    const reviewers = tasks.flatMap(({ isReview, workerId }) => (isReview ? [workerId] : []));
    if (!task.isReview && reviewers.length && task.reviewedAt === null) {
      const isLooking = workers.some((one) => reviewers.includes(one.chat.id) && one.turns.at(-1)?.state === 'working') && !isStopped;
      return { column: 'check', state: isLooking ? 'working' : 'new', text: isLooking ? 'Being reviewed' : 'Done, will be reviewed at the end', icon: isLooking ? 'working' : 'new' };
    }
    return finished(chat, task);
  }

  if (task.startedAt === null) {
    const before = tasks.flatMap(({ id, title, takenInAt }) => (task.after.includes(id) && takenInAt === null ? [`“${title}”`] : []));
    if (before.length) return { ...NOT_BEGUN, text: task.isReview ? 'Waits for the others' : `Waits for ${before.length > 1 ? `${before.slice(0, -1).join(', ')} and ` : ''}${before.at(-1)}` };
    return { ...NOT_BEGUN, text: isStopped ? 'Not started' : 'Waits for its turn' };
  }

  // A reviewer builds nothing.
  const column = task.isReview ? 'check' : 'build';
  if (isAtIt && teamAsks(chat).some(({ chatId }) => chatId === task.workerId)) return { column, state: 'needs-you', text: 'Asks for approval', icon: 'approval' };
  // Also when the team stopped for it, because nobody knows until when: another agent can still do it.
  if (task.waitsForAgent && (!isStopped || stoppedForAgent(chat.chat.team!.problem))) {
    return { column, state: 'new', text: waitWords(task.waitsForAgent), icon: 'limit' };
  }
  if (task.waitsFor && !isStopped) {
    const { chatId, title, what } = task.waitsFor;
    const whose = `${what === 'tests' ? 'the tests' : 'the setup'} of ${chatId === chat.chat.id ? 'another task' : `“${title}”`}`;
    return { column: task.handedInAt !== null ? 'check' : column, state: 'new', text: `Waits for ${whose}`, icon: 'new' };
  }
  if (task.handedInAt !== null) {
    const isRunning = task.check?.state === 'running' && !isStopped;
    const isTesting = isRunning && task.check!.tests.some(({ state }) => state === 'running');
    return { column: 'check', state: isRunning ? 'working' : 'new', text: isTesting ? 'Running the tests' : isRunning ? 'Being checked' : 'Waits for its check', icon: isRunning ? 'working' : 'new' };
  }
  if (turn?.state === 'working') return { column, state: 'working', text: doing(task), icon: 'working' };
  if (turn?.state === 'failed') return { column, state: 'failed', text: 'Failed', icon: 'failed' };
  if (isStopped || turn?.state === 'stopped') return { column, state: 'stopped', text: 'Stopped', icon: 'stopped' };
  if (task.question !== null) return { column, state: 'new', text: 'Waits for your agent', icon: 'new' };
  return { column, state: 'new', text: 'Waits for its turn', icon: 'new' };
}

/** What its worker is at, from why it has the task. */
function doing({ isReview, check, findings }: Task): string {
  const open = findings.filter(({ isSolved }) => !isSolved).length;
  if (isReview) return 'Reviewing';
  if (check?.state === 'returned') return check.clashes.length ? 'Solving a clash' : 'Tests failed, trying again';
  return open ? `Working on ${open} ${open === 1 ? 'finding' : 'findings'}` : 'Working';
}

function finished(chat: ChatState, { isReview, findings }: Task): TaskStatus {
  const open = findings.filter(({ isSolved }) => !isSolved).length;
  const isOver = chat.chat.team?.state === 'done';
  const result = isOver && chat.items.findLast((item): item is ResultItem => item.kind === 'result');
  if (result && result.state === 'accepted') return { ...DONE, state: 'accepted', text: 'Accepted', icon: 'accepted' };
  if (result && result.state === 'thrown-away') return { ...DONE, state: 'thrown-away', text: 'Thrown away', icon: 'thrown-away' };
  if (isReview) return { ...DONE, text: 'Done' };
  if (open) return { ...DONE, text: `${open} ${open === 1 ? 'finding' : 'findings'} left open`, icon: 'problem' };
  if (result && (result.state === 'open' || result.state === 'partly-accepted')) return { ...DONE, ...resultStatus(result) };
  return { ...DONE, text: isOver ? 'Done' : 'Waits for the others' };
}

/** Its work is in. A review can still send it back, and then it is not done any more. */
export const isTaskDone = (chat: ChatState, task: Task) => task.takenInAt !== null || taskStatus(chat, task).column === 'finish';

/** How far a team is: how many of its tasks are done. */
export const progressOf = (chat: ChatState) => {
  const tasks = chat.team?.tasks ?? [];
  return { done: tasks.filter((task) => isTaskDone(chat, task)).length, all: tasks.length };
};

/** What the user reads before workers get Full access. The yes to it is `agreesToFull`. */
export const TEAM_FULL_ACCESS = 'Everyone who changes files will do anything without asking, also push, post under your name and change files outside their own copy. Several can work at the same time. Puffin cannot take back what they do outside their copies.';

/** From the careful one. Each falls back to those before it, and none to a freer one: the user did not choose that. */
const INSTEAD: Record<WorkerMode, WorkerMode[]> = { ask: ['ask'], edits: ['edits', 'ask'], auto: ['auto', 'edits', 'ask'], guarded: ['guarded', 'edits', 'ask'], full: ['full', 'edits', 'ask'] };

/** `turnedOff`: what is off at this moment whatever the model, also for one that is not in the list any more. */
type Offer = Pick<Agent, 'modes' | 'models'> & { turnedOff?: AgentModel['withoutModes'] };

/**
 * The mode that a worker of this agent gets when the user chooses how much workers ask: that kind, or
 * else one that asks more. Null when the agent has none of those. Say it when `kind` differs.
 */
export function workerMode({ modes, models, turnedOff = [] }: Offer, modelId: string, wanted: WorkerMode): AgentMode | null {
  const without = [...turnedOff, ...(models.find(({ id }) => id === modelId)?.withoutModes ?? [])];
  for (const kind of INSTEAD[wanted]) {
    const mode = modes.find((one) => one.kind === kind && !without.some(({ modeId }) => modeId === one.id));
    if (mode) return mode;
  }
  return null;
}

const KIND_NAMES: Record<WorkerMode, string> = { ask: 'Ask', edits: 'Accept edits', auto: 'Auto', guarded: 'Auto with Puffin’s safeguards', full: 'Full access' };

/** Why a worker with this model cannot have it, in words. Null when it can. */
export function whyNotWorkerMode({ name, modes, models, turnedOff = [] }: Offer & Pick<Agent, 'name'>, modelId: string, wanted: WorkerMode): string | null {
  const without = [...turnedOff, ...(models.find(({ id }) => id === modelId)?.withoutModes ?? [])];
  const mode = modes.find(({ kind }) => kind === wanted);
  if (!mode) return `${name} does not have ${KIND_NAMES[wanted]}.`;
  return without.find(({ modeId }) => modeId === mode.id)?.reason ?? null;
}
