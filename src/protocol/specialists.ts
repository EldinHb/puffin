import { z } from 'zod';
import type { Agent, AgentModel, Chat, LookItem, Project, ProposedWorker, TeamItem } from './records.ts';

// Specialists: agents that are good at one thing. The agent of a chat, the lead, asks them for a look or lets them build in a team.

const id = z.string().min(1);

/** The most of each. The first three are in characters. */
export const SPECIALIST_SIZES = { name: 40, line: 120, text: 4000, on: 20 };

/** The agent that the chat itself has. */
export const LIKE_CHAT = 'like-chat';
/** Another agent than who built it. When there is none, the one of the chat. */
export const ANOTHER = 'another';
/** The model that an agent has for hard work, and the one for all else: `model.strength`. */
export const Strength = z.enum(['strong', 'everyday']);
export type Strength = z.infer<typeof Strength>;
/** The ids of effort that have an order, from least to most. Of any other nobody knows where it stands. */
export const EFFORTS = ['none', 'low', 'medium', 'high', 'xhigh', 'max'];

export const Specialist = z.object({
  /** Of Puffin’s own: "designer", "frontend", "backend", "tester", "reviewer" or "security". Of a plugin it has a slash in it. */
  id,
  name: z.string(),
  /** What it is good at. The lead chooses by this line. */
  line: z.string(),
  /** Its instructions. Not in it are Puffin’s own rules around them, such as how to hand in. Of a plugin it is what others wrote: show all of it before the switch. */
  text: z.string(),
  /** False: it only reads. The engine holds it to that, whatever the mode of the chat. Always false for one of a plugin. */
  mayChange: z.boolean(),
  /** LIKE_CHAT, ANOTHER, or the id of an agent. */
  agent: z.string(),
  /** A strength, or the id of a model. The last only with the id of an agent in `agent`. */
  model: z.string(),
  /** When the model does not have it, the default of the model counts. Null for that default. */
  effortId: id.nullable(),
  /** Only offered in this project. Null for all. Then it takes the place of a general one with the same name. */
  projectId: id.nullable(),
  /** Off: the lead does not know it. */
  isOn: z.boolean(),
  from: z.enum(['puffin', 'user', 'plugin']),
  /** One of Puffin’s that the user changed. `resetSpecialist` makes it as it was. */
  isChanged: z.boolean(),
  plugin: z.object({ id, name: z.string(), /** Of these words. The switch sends it back, so that nobody turns on what they did not see. */ version: z.string(), /** It was on, and is off since an update has other words. */ hasNewWords: z.boolean() }).optional(),
});
export type Specialist = z.infer<typeof Specialist>;

const say = (text: string) => ({ message: text });
/** What the form gives. `specialistProblem` says what is wrong in it, before and after sending. */
export const SpecialistDraft = z.strictObject({
  name: z.string().trim(),
  line: z.string().trim(),
  text: z.string().trim().max(SPECIALIST_SIZES.text, say(`Instructions can have ${SPECIALIST_SIZES.text} characters.`)),
  mayChange: z.boolean(),
  agent: id,
  model: id,
  effortId: id.nullable(),
  projectId: id.nullable(),
});
export type SpecialistDraft = z.infer<typeof SpecialistDraft>;

/** When the lead uses them. "Words win": what the user asks for in a message comes before this. */
export const WithSpecialists = z.enum(['alone', 'ask', 'itself']);
export type WithSpecialists = z.infer<typeof WithSpecialists>;
/** The question above that choice, wherever it is. */
export const WHEN_SPECIALISTS = 'When may your agent bring in specialists?';
export const WITH_SPECIALISTS: { id: WithSpecialists; name: string; about: string }[] = [
  { id: 'alone', name: 'Alone', about: 'Your agent does everything itself. It only brings in a specialist when you ask.' },
  { id: 'ask', name: 'Ask me first', about: 'A specialist may check something at any time, such as a designer who reads a screen. Before several agents start changing files, you see a plan and say yes or no.' },
  { id: 'itself', name: 'By itself', about: 'The same, but they start without your yes. You can stop them, and you accept the result. You also choose how much they ask.' },
];
/** Of a chat from before there was a choice. */
export const withSpecialistsOf = ({ withSpecialists }: Pick<Chat, 'withSpecialists'>): WithSpecialists => withSpecialists ?? 'ask';

const isSame = (one: string, other: string) => one.trim().toLowerCase() === other.trim().toLowerCase();
/** The lead and Puffin speak under these names. */
const TAKEN = ['Lead', 'Your agent', 'Puffin', 'Everyone'];

/** Of an agent with `staysOnline`, for one that only reads. */
export const onlineWords = ({ name }: Pick<Agent, 'name'>) => `${name} only reads here too, but it stays connected to the internet. So Puffin checks its commands instead of closing it off.`;

/** What is wrong with it, as a sentence for the form. Null when it can be saved. `id` is of the one that is changed. */
export function specialistProblem(draft: SpecialistDraft, all: Specialist[], projects: Pick<Project, 'id' | 'name'>[], id: string | null): string | null {
  const { name, line, mayChange, agent, model, projectId } = draft;
  if (!name.trim()) return 'It has no name yet.';
  if (name.trim().length > SPECIALIST_SIZES.name) return `A name can have ${SPECIALIST_SIZES.name} characters.`;
  if (/[\n“”"]/.test(name)) return 'A name is one line, without quotes.';
  if (TAKEN.some((one) => isSame(one, name))) return `“${name.trim()}” is somebody else in a team. Choose another name.`;
  if (!line.trim()) return 'Say what it is good at. Your agent chooses by that.';
  if (line.trim().length > SPECIALIST_SIZES.line) return `What it is good at can have ${SPECIALIST_SIZES.line} characters.`;
  if (line.includes('\n')) return 'Say what it is good at in one line.';
  if (all.some((one) => one.id !== id && one.from !== 'plugin' && one.projectId === projectId && isSame(one.name, name))) {
    const where = projectId === null ? 'all projects' : (projects.find((one) => one.id === projectId)?.name ?? 'that project');
    return `There is a ${name.trim()} for ${where} already. Choose another name, or ${projectId === null ? 'one' : 'another'} project.`;
  }
  if (mayChange && agent === ANOTHER) return 'One that changes files cannot be “Different from who wrote the code”. Choose another agent.';
  if (!Strength.options.some((one) => one === model) && (agent === LIKE_CHAT || agent === ANOTHER)) return 'Choose an agent before you choose one of its models.';
  return null;
}

/** Those that the lead knows in this project. The user’s own word goes before that of a plugin, and one for the project before a general one. */
export function specialistsFor(all: Specialist[], projectId: string): Specialist[] {
  const on = all.filter((one) => one.isOn && (one.projectId === null || one.projectId === projectId));
  const weight = ({ projectId, from }: Specialist) => (projectId !== null ? 2 : from !== 'plugin' ? 1 : 0);
  return on.filter((one) => !on.some((other) => other !== one && isSame(other.name, one.name) && (weight(other) > weight(one) || (weight(other) === weight(one) && on.indexOf(other) < on.indexOf(one)))));
}

/** Why an agent cannot do work now, after its name: “is not signed in”. Null when it can. */
export function whyNot({ problem, models }: Pick<Agent, 'problem' | 'models'>): string | null {
  if (problem?.code === 'agent-not-signed-in') return 'is not signed in';
  if (problem?.code === 'agent-not-installed') return 'is not installed';
  return problem || !models.length ? 'cannot be used now' : null;
}

/** For the page: that the agent it wants is not there. Null when all is well. */
export function insteadOf({ agent: wanted }: Pick<Specialist, 'agent'>, agents: Agent[]): string | null {
  if (wanted === LIKE_CHAT || wanted === ANOTHER) return null;
  const agent = agents.find(({ id }) => id === wanted);
  const why = agent ? whyNot(agent) : null;
  if (agent && !why) return null;
  return `${agent?.name ?? 'Its agent'} ${why ?? 'is not there'}. Until then it uses the same agent as your chat.`;
}

export type Choice = Pick<Chat, 'agentId' | 'modelId' | 'effortId'>;

export interface Chosen extends Choice {
  /** What the user has to know about it, such as that the agent it wanted is not there. */
  note: string | null;
}

/**
 * The agent, model and effort that a specialist gets now. The engine and the plan both go by this, also when the user puts another
 * specialist in a plan. `makers` are the ids of the agents that built what it looks at. `cannot` says of agents why they are out of it, after their name.
 */
export function chosenFor(specialist: Pick<Specialist, 'agent' | 'model' | 'effortId' | 'mayChange'>, chat: Choice, agents: Agent[], makers: string[], cannot: { agentId: string; why: string }[] = []): Chosen {
  const whyOf = (agent: Agent) => whyNot(agent) ?? cannot.find(({ agentId }) => agentId === agent.id)?.why ?? null;
  const own = agents.find(({ id }) => id === chat.agentId)!;
  const isOther = ({ id }: Agent) => !makers.includes(id);
  const wanted = specialist.agent === LIKE_CHAT ? own : specialist.agent === ANOTHER ? (agents.find((one) => isOther(one) && !whyOf(one)) ?? agents.find(isOther)) : agents.find(({ id }) => id === specialist.agent);
  const why = wanted ? whyOf(wanted) : 'is not there';
  // When the one of the chat cannot either, any other that can is better than nobody.
  const agent = wanted && !why ? wanted : whyOf(own) ? (agents.find((one) => !whyOf(one)) ?? own) : own;
  const isSameMaker = !specialist.mayChange && makers.includes(agent.id);
  const instead = isSameMaker ? 'so an agent that built it also checks it' : `so ${agent.name} does it`;
  const gone = !why ? null : wanted ? `${wanted.name} ${why}` : specialist.agent === ANOTHER ? 'There is no other agent' : 'Its agent is not there';

  const byStrength = (strength: string): AgentModel | undefined => agent.models.find((one) => one.strength === strength);
  const isExact = !Strength.options.some((one) => one === specialist.model);
  const exact = isExact && agent === wanted ? agent.models.find(({ id }) => id === specialist.model) : undefined;
  const usual = agent.models.find(({ id }) => id === (agent === own ? chat.modelId : agent.defaultModelId)) ?? agent.models[0];
  const model = exact ?? byStrength(specialist.model) ?? usual;
  const isGone = isExact && agent === wanted && !exact;
  return {
    agentId: agent.id,
    modelId: model?.id ?? chat.modelId,
    effortId: model?.efforts.some(({ id }) => id === specialist.effortId) ? specialist.effortId : (model?.defaultEffortId ?? null),
    note: gone ? `${gone}, ${instead}.` : isGone ? `${agent.name} does not have its model any more, so it gets ${model?.name ?? 'another one'}.` : null,
  };
}

/** The names of members that are the same specialist: “Frontend” and “Frontend 2”. */
export function uniqueName(name: string, taken: string[]): string {
  const isFree = (one: string) => !taken.some((other) => isSame(other, one));
  if (isFree(name)) return name;
  let number = 2;
  while (!isFree(`${name} ${number}`)) number++;
  return `${name} ${number}`;
}

/** What the line of a look says, after the name of the specialist in `item.name`. `status` is for beside it, and `isError` for how it looks. */
export function lookWords({ state, question, remarks, before, problem }: Pick<LookItem, 'state' | 'question' | 'remarks' | 'before' | 'problem'>): { says: string; status: string | null; isError: boolean } {
  const who = before === 'remembers' ? ', who worked here before, ' : ' ';
  switch (state) {
    case 'waiting':
      return { says: `${who}is checking: “${question}”`, status: 'Waits for its turn', isError: false };
    case 'working':
      return { says: `${who}is checking: “${question}”`, status: before === 'fresh' ? 'Starts fresh, with its last summary' : 'Working', isError: false };
    case 'done':
      return { says: `${who}checked this: ${remarks.length ? `${remarks.length} ${remarks.length === 1 ? 'remark' : 'remarks'}` : 'read the answer'}`, status: null, isError: false };
    case 'stopped':
      return { says: ' was stopped. Your agent goes on without it.', status: null, isError: false };
    case 'failed':
      return { says: ` could not finish: ${problem?.message ?? 'nobody knows why.'} Your agent goes on without it.`, status: null, isError: true };
  }
}

export interface Stage {
  name: string;
  /** Titles of tasks, in the order of the plan. */
  tasks: string[];
  /** Names of who looks at all of it. Only in the last stage. */
  reviewers: string[];
}

/** The plan in the order in which it can be done. Tasks of one stage are only side by side when several do them. */
export function stagesOf({ tasks, workers }: { tasks: Pick<TeamItem['tasks'][number], 'title' | 'worker' | 'after'>[]; workers: Pick<ProposedWorker, 'name' | 'isReviewer'>[] }): Stage[] {
  const levels = new Map<string, number>();
  const levelOf = (title: string, seen: string[] = []): number => {
    const known = levels.get(title);
    if (known !== undefined) return known;
    const { after = [] } = tasks.find((one) => one.title === title) ?? {};
    // One that waits for a task of the team that works already has nothing in this plan to wait for.
    const level = Math.max(0, ...after.filter((one) => !seen.includes(one) && tasks.some((other) => other.title === one)).map((one) => 1 + levelOf(one, [...seen, title])));
    levels.set(title, level);
    return level;
  };
  const all: (typeof tasks)[] = [];
  for (const one of tasks) (all[levelOf(one.title)] ??= []).push(one);
  const stages = all.map((some, index): Stage => {
    const isBeside = new Set(some.map(({ worker }) => worker)).size > 1;
    return { name: `${index ? 'Then' : isBeside && all.length === 1 ? 'Side by side' : 'First'}${isBeside && (index || all.length > 1) ? ', side by side' : ''}`, tasks: some.map(({ title }) => title), reviewers: [] };
  });
  const reviewers = workers.flatMap(({ name, isReviewer }) => (isReviewer ? [name] : []));
  return reviewers.length ? [...stages, { name: stages.length ? 'At the end' : 'First', tasks: [], reviewers }] : stages;
}

/** “Your last three teams cost $2.10 to $5.80.” Null when none has a known price. */
export function pastWords(past: TeamItem['past']): string | null {
  if (!past) return null;
  const dollars = (amount: number) => `$${amount.toFixed(2)}`;
  if (past.count === 1) return `Your last team cost ${dollars(past.most)}.`;
  const count = past.count === 2 ? 'two' : 'three';
  return dollars(past.least) === dollars(past.most) ? `Your last ${count} teams cost ${dollars(past.most)} each.` : `Your last ${count} teams cost ${dollars(past.least)} to ${dollars(past.most)}.`;
}

/** Of the agents in a plan, those that are nearly at a limit: “Claude Code has used 84% of its 5 hours. This team may reach the limit.” */
export const nearlyFull = (agents: Pick<Agent, 'id' | 'name' | 'subscription'>[], agentIds: string[], now: number): string[] =>
  agents.filter(({ id }) => agentIds.includes(id)).flatMap(({ name, subscription }) =>
    (subscription?.windows ?? []).filter(({ usedPercent, resetsAt }) => usedPercent >= 80 && (resetsAt === null || resetsAt > now)).map((one) => `${name} has used ${Math.floor(one.usedPercent)}% of its ${one.name === 'Week' ? 'week' : one.name}. This team may reach the limit.`));
