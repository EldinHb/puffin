import { workerMode, type Agent, type AgentModel, type ProposedWorker, type WorkerMode } from '../../protocol/index.ts';
import { listed } from '../lib/text.ts';

// What the user can choose for a team before it starts, and what that comes down to.

/** Without Auto: it judges by what the user asked, and to a worker the lead speaks. */
export type TeamMode = Exclude<WorkerMode, 'auto'>;

export const ASKS: Record<TeamMode, { name: string; description: string }> = {
  ask: { name: 'Ask', description: 'They ask before edits and commands, except what you always allow.' },
  edits: { name: 'Accept edits', description: 'Edits in their own copies go through. Most commands ask.' },
};

export type Choice = Pick<ProposedWorker, 'name' | 'agentId' | 'modelId' | 'effortId'>;

/** The effort stays when the other model has it too. */
export function withModel(one: Choice, agent: Agent, model: AgentModel): Choice {
  return { name: one.name, agentId: agent.id, modelId: model.id, effortId: model.efforts.some(({ id }) => id === one.effortId) ? one.effortId : model.defaultEffortId };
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
  const names = all.filter((one) => modelOf(agents, one)?.hasPrice === false).map(({ name }) => name);
  return names.length ? `The limit does not count ${listed(names)}, because Puffin does not know what ${names.length === 1 ? 'that model costs' : 'those models cost'}.` : null;
}
