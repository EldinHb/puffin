import { uniqueName, workerMode, type Agent, type AgentModel, type ProposedWorker, type Specialist, type WorkerMode } from '../../protocol/index.ts';
import { listed, shortName } from '../lib/text.ts';

// What the user can choose for a team before it starts, and what that comes down to.

/** Without Auto: it judges by what the user asked, and to a worker the lead speaks. */
export type TeamMode = Exclude<WorkerMode, 'auto'>;

export const ASKS: Record<TeamMode, { name: string; description: string }> = {
  ask: { name: 'Ask', description: 'They ask before edits and commands, except what you always allow.' },
  edits: { name: 'Accept edits', description: 'Edits in their own copies go through. Most commands ask.' },
};

export type Choice = Pick<ProposedWorker, 'name' | 'specialistId' | 'agentId' | 'modelId' | 'effortId'>;

/** The effort stays when the other model has it too. */
export function withModel(one: Choice, agent: Agent, model: AgentModel): Choice {
  return { ...one, agentId: agent.id, modelId: model.id, effortId: model.efforts.some(({ id }) => id === one.effortId) ? one.effortId : model.defaultEffortId };
}

export const withAgent = (one: Choice, agent: Agent): Choice => withModel(one, agent, agent.models.find(({ id }) => id === agent.defaultModelId) ?? agent.models[0]!);

const agentOf = (agents: Agent[], { agentId }: Choice) => agents.find(({ id }) => id === agentId);
export const modelOf = (agents: Agent[], one: Choice) => agentOf(agents, one)?.models.find(({ id }) => id === one.modelId);

/** Why this way of asking cannot be chosen: no worker would have it. */
export function whyNotMode(agents: Agent[], builders: Choice[], wanted: TeamMode): string | null {
  const all = builders.flatMap((one) => agentOf(agents, one) ?? []);
  if (!all.length || builders.some((one) => { const agent = agentOf(agents, one); return agent && workerMode(agent, one.modelId, wanted)?.kind === wanted; })) return null;
  return all.flatMap(({ modes }) => modes.find(({ kind }) => kind === wanted)?.notForWorkers ?? [])[0] ?? 'None of these agents can work in this way.';
}

/** Who gets a more careful way than was chosen, in words. */
export function otherwise(agents: Agent[], builders: Choice[], wanted: TeamMode): string[] {
  return builders.flatMap((one) => {
    const agent = agentOf(agents, one);
    const mode = agent && workerMode(agent, one.modelId, wanted);
    return mode && mode.kind !== wanted ? [`${one.name} works in ${mode.name}, because ${agent.name} has no ${ASKS[wanted].name} here.`] : [];
  });
}

/** Whose work a limit does not count. */
export function unpriced(agents: Agent[], all: Choice[]): string | null {
  const models = all.map((one) => modelOf(agents, one)).filter((model) => model?.hasPrice === false);
  const names = [...new Set(models.map((model) => shortName(model!.name)))];
  return !names.length ? null : names.length === 1 ? `The price of ${names[0]} is not known, so a limit does not count it.` : `The prices of ${listed(names)} are not known, so a limit does not count them.`;
}

/** By the name in the plan, what each is called now. The user can have put another specialist in the place of one. `there` are the names of who builds in the team already. The engine gives the same names (`begin` in `teams.ts`). */
export function namesOf(workers: Pick<ProposedWorker, 'name' | 'specialistId'>[], chosen: Record<string, Choice>, specialists: Pick<Specialist, 'id' | 'name'>[], there: string[] = []): Record<string, string> {
  const other = ({ name, specialistId }: (typeof workers)[number]) => (chosen[name]?.specialistId === specialistId ? undefined : specialists.find(({ id }) => id === chosen[name]?.specialistId)?.name);
  const names: Record<string, string> = Object.fromEntries(workers.flatMap((one) => (other(one) === undefined ? [[one.name, one.name]] : [])));
  for (const one of workers) names[one.name] ??= uniqueName(other(one)!, [...there, ...Object.values(names)]);
  return names;
}

/** The agent that reviews also built a part of it. */
export function sameMaker(agents: Agent[], reviewer: Choice, builders: Choice[]): string | null {
  return builders.some(({ agentId }) => agentId === reviewer.agentId) ? `${agentOf(agents, reviewer)?.name ?? 'This agent'} built a part of this too, and now also checks it.` : null;
}
