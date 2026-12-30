import { TEAM_FULL_ACCESS, uniqueName, whyNotWorkerMode, workerMode, type Agent, type AgentModel, type Fit, type ProposedWorker, type Specialist, type TeamItem, type WorkerMode } from '../../protocol/index.ts';
import { effortName } from '../chat/models.ts';
import { listed, shortName } from '../lib/text.ts';

// What the user can choose for a team before it starts, and what that comes down to.

export type TeamMode = WorkerMode;
/** Wider than Accept edits. Only by the choice of the user, and named wherever a team can be seen. */
export type WiderMode = Extract<WorkerMode, 'auto' | 'guarded' | 'full'>;
export const isWider = (mode: string | undefined): mode is WiderMode => mode === 'auto' || mode === 'guarded' || mode === 'full';

export const ASKS: Record<TeamMode, { name: string; description: string }> = {
  ask: { name: 'Ask', description: 'They ask before edits and commands, except what you always allow.' },
  edits: { name: 'Accept edits', description: 'Edits in their own copies go through. Most commands ask.' },
  auto: { name: 'Auto', description: 'Another model judges what they do, and not you. It can take what your agent writes for something that you allowed. Puffin asks nothing of its own, also not before a push or a post.' },
  guarded: { name: 'Auto with Puffin’s safeguards', description: 'For who has no Auto of their own. No model judges: what a safeguard is about asks you, the rest runs.' },
  full: { name: 'Full access', description: 'They ask nothing, also not before a push, a post or a change outside their own copies. Several can work at the same time.' },
};

/** Where a team starts until the user chooses: as careful as the chat when that is in Ask, else Accept edits. Also for the mode of a card, because one from before the user could choose can have the lead's Auto. */
export const startsIn = (chatKind: string | undefined): 'ask' | 'edits' => (chatKind === 'ask' ? 'ask' : 'edits');

/** Only what the user's yes recorded. An older plan has the lead's Auto in `mode`, which no worker ever got. */
export const approvedMode = ({ answer }: Pick<TeamItem, 'answer'>) => answer?.mode;

/** What the user reads before the yes to Full access: for the one who builds in a plan, or for teams that start by themselves. */
export function fullWords(who: { builder: string } | { where: 'this chat' | 'a new chat' } | null): string {
  if (!who) return TEAM_FULL_ACCESS;
  if ('where' in who) return `When your agent starts a team by itself in ${who.where}, ${TEAM_FULL_ACCESS.charAt(0).toLowerCase()}${TEAM_FULL_ACCESS.slice(1)}`;
  return `${who.builder} will do anything without asking, also push, post under your name and change files outside its own copy. Puffin cannot take back what it does outside its copy.`;
}

/** What those at work in a wider mode do. `names` is null when that is everyone who changes files. */
export function worksIn(mode: WiderMode, names: string[] | null): string {
  const isOne = names?.length === 1;
  const who = names ? listed(names) : 'They';
  const work = isOne ? 'works' : 'work';
  if (mode === 'guarded') return `${who} ${work} in Auto with Puffin’s safeguards: no model judges, and only what a safeguard is about asks you.`;
  return mode === 'full' ? `${who} ${work} in Full access and ${isOne ? 'asks' : 'ask'} nothing, also not before a push.` : `${who} ${work} in Auto: another model judges what ${isOne ? 'it does' : 'they do'}, and not you.`;
}

/** A change that some only fully have once the turn that they were in is over. `mode` null is what each had before. */
export interface Later {
  mode: TeamMode | null;
  turns: { chatId: string; name: string; turnId: string }[];
}

/** For whom that still is so: those who are in that same turn. Null when nobody is, and then it stays null. */
export function laterWords({ mode, turns }: Later, now: { chatId: string; turnId: string | undefined; isWorking: boolean }[]): string | null {
  const names = turns.filter((then) => now.some((one) => one.chatId === then.chatId && one.turnId === then.turnId && one.isWorking)).map(({ name }) => name);
  if (!names.length) return null;
  const [their, turn] = names.length === 1 ? ['its', 'turn'] : ['their', 'turns'];
  return `For ${listed(names)}, ${mode ? `${ASKS[mode].name}` : 'this'} only fully counts from ${their} next ${turn}.`;
}

/** Who did not get what was chosen, and why. One sentence for all with the same. */
export function otherSentences(chosen: TeamMode, others: { name: string; mode: TeamMode; why: string }[]): string[] {
  const all = new Map<string, { names: string[]; mode: TeamMode; why: string }>();
  for (const { name, mode, why } of others) {
    const key = `${mode} ${why}`;
    all.set(key, { mode, why, names: [...(all.get(key)?.names ?? []), name] });
  }
  return [...all.values()].map(({ names, mode, why }) => `${ASKS[chosen].name} is not there for ${listed(names)}, so ${names.length === 1 ? 'it gets' : 'they get'} ${ASKS[mode].name}. ${why}`);
}

export type Choice = Pick<ProposedWorker, 'name' | 'specialistId' | 'agentId' | 'modelId' | 'effortId'>;

/** The effort stays when the other model has it too. */
export function withModel(one: Choice, agent: Agent, model: AgentModel): Choice {
  return { ...one, agentId: agent.id, modelId: model.id, effortId: model.efforts.some(({ id }) => id === one.effortId) ? one.effortId : model.defaultEffortId };
}

export const withAgent = (one: Choice, agent: Agent): Choice => withModel(one, agent, agent.models.find(({ id }) => id === agent.defaultModelId) ?? agent.models[0]!);

const agentOf = (agents: Agent[], { agentId }: Choice) => agents.find(({ id }) => id === agentId);
export const modelOf = (agents: Agent[], one: Choice) => agentOf(agents, one)?.models.find(({ id }) => id === one.modelId);

// ---- The model and effort that the lead chose, when they differ from the setting ----

type Chosen = Pick<ProposedWorker, 'specialistId' | 'agentId' | 'modelId' | 'effortId'>;

/** What the lead said of its choice, while this has exactly what it chose. Anything else is another’s choice, and needs no reason. */
export const fitOf = (proposed: Chosen & Pick<ProposedWorker, 'fit'>, now: Chosen): Fit | undefined =>
  (['specialistId', 'agentId', 'modelId', 'effortId'] as const).every((key) => now[key] === proposed[key]) ? proposed.fit : undefined;

/** “Sonnet 5.6, High”. Null when the model is gone. */
function modelWords(agent: Agent | undefined, { modelId, effortId }: Fit['usual'], isModel = true, isEffort = true): string | null {
  const model = agent?.models.find(({ id }) => id === modelId);
  if (!agent || !model) return null;
  return [isModel && shortName(model.name), isEffort && model.efforts.length > 0 && effortName(agent, modelId, effortId)].filter(Boolean).join(', ') || null;
}

/** The line about that choice. It says “gives” where it can still be changed, and “gave” afterwards. */
export function fitWords(agents: Agent[], { agentId, modelId, effortId }: Chosen, { why, usual }: Fit, gives: 'gives' | 'gave'): string {
  const isModel = modelId !== usual.modelId;
  const isEffort = effortId !== usual.effortId;
  const first = `Your agent chose this ${isModel && isEffort ? 'model and effort' : isModel ? 'model' : 'effort'}: ${why.replace(/[.\s]+$/, '')}.`;
  const setting = modelWords(agents.find(({ id }) => id === agentId), usual, isModel, isEffort);
  return setting ? `${first} The setting ${gives} ${setting}.` : first;
}

/** The way from what the lead chose to the setting and back, for the menu of a row. Null when there is none, or it cannot be taken now. */
export function backTo(agents: Agent[], withoutAgents: { agentId: string }[], proposed: ProposedWorker, now: Chosen) {
  const { fit, specialistId, agentId } = proposed;
  if (!fit || now.specialistId !== specialistId) return null;
  const isSetting = now.agentId === agentId && now.modelId === fit.usual.modelId && now.effortId === fit.usual.effortId;
  const { modelId, effortId } = isSetting ? proposed : fit.usual;
  const agent = agents.find(({ id }) => id === agentId);
  const model = agent?.models.find(({ id }) => id === modelId);
  const isThere = model && !agent!.problem && !withoutAgents.some((one) => one.agentId === agentId) && (effortId === null || model.efforts.some(({ id }) => id === effortId));
  if (!isThere) return null;
  return { text: isSetting ? 'Back to what your agent chose' : 'Back to the setting', sub: modelWords(agent, { modelId, effortId })!, isSetting, choice: { agentId, modelId, effortId } };
}

/** Why this way of asking cannot be chosen: no worker would have it. */
export function whyNotMode(agents: Agent[], builders: Choice[], wanted: TeamMode): string | null {
  const all = builders.flatMap((one) => agentOf(agents, one) ?? []);
  if (!all.length || builders.some((one) => { const agent = agentOf(agents, one); return agent && workerMode(agent, one.modelId, wanted)?.kind === wanted; })) return null;
  return builders.flatMap((one) => { const agent = agentOf(agents, one); return (agent && whyNotWorkerMode(agent, one.modelId, wanted)) ?? []; })[0] ?? 'None of these agents can work in this way.';
}

/** Who gets a more careful way than was chosen, in words. */
export function otherwise(agents: Agent[], builders: Choice[], wanted: TeamMode): string[] {
  return otherSentences(
    wanted,
    builders.flatMap((one) => {
      const agent = agentOf(agents, one);
      const mode = agent && workerMode(agent, one.modelId, wanted);
      return mode && mode.kind !== wanted ? [{ name: one.name, mode: mode.kind as TeamMode, why: whyNotWorkerMode(agent, one.modelId, wanted) ?? `${agent.name} does not have it.` }] : [];
    }),
  );
}

/** Why no agent on this computer can have this way, with any of its models. Null when one can. */
export function nobodyHas(agents: Agent[], wanted: TeamMode): string | null {
  // One that is missing has no models, and says nothing about what it could do.
  const reasons = agents.flatMap((agent) => (agent.problem ? [] : agent.models.map(({ id }) => whyNotWorkerMode(agent, id, wanted))));
  return !reasons.length || reasons.includes(null) ? null : reasons[0]!;
}

/** Whose work a limit does not count. */
export function unpriced(agents: Agent[], all: Choice[]): string | null {
  const models = all.map((one) => modelOf(agents, one)).filter((model) => model?.hasPrice === false);
  const names = [...new Set(models.map((model) => shortName(model!.name)))];
  return !names.length ? null : names.length === 1 ? `The price of ${names[0]} is not known, so a limit does not count it.` : `The prices of ${listed(names)} are not known, so a limit does not count them.`;
}

/** By the name in the plan, what each is called now. The user can have put another specialist in the place of one. `there` are the names of everyone in the team already. The engine gives the same names (`begin` in `teams.ts`). */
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
