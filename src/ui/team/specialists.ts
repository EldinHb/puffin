import { ANOTHER, LIKE_CHAT, Strength, type Agent, type AgentModel, type Specialist, type SpecialistDraft } from '../../protocol/index.ts';
import type { IconName } from '../icons/icons.ts';

/** The shapes that agents have, each its own. */
export type AgentShape = 'a' | 'b' | 'c' | 'd';

// How a specialist looks, and what its choices are called.

export interface Look {
  shape: AgentShape;
  icon: IconName;
}

/** Those of Puffin. Who only reads has a colour and shape of its own. */
const OURS: Record<string, Look> = {
  designer: { shape: 'b', icon: 'palette' },
  frontend: { shape: 'c', icon: 'web' },
  backend: { shape: 'b', icon: 'database' },
  tester: { shape: 'c', icon: 'checklist' },
  reviewer: { shape: 'd', icon: 'rule' },
  security: { shape: 'd', icon: 'shield' },
};

/** By the name. Only for a picture, so a name that says nothing gets a tool. */
const TRADES: [RegExp, IconName][] = [
  [/back|server|api|data|store|import/i, 'database'],
  [/front|interface|\bui\b|screen|web|page/i, 'web'],
  [/design|colou?r|style/i, 'palette'],
  [/test|check/i, 'checklist'],
  [/secur|safe|privacy/i, 'shield'],
  [/doc|text|writ|word|name/i, 'description'],
];
export const tradeOf = (name: string): IconName => TRADES.find(([words]) => words.test(name))?.[1] ?? 'build';

/** The same everywhere, also when the specialist was changed or is gone since. One of a plugin has a slash in its id, and only reads. */
export function lookOfSpecialist(id: string, name: string): Look {
  if (OURS[id]) return OURS[id];
  const isEven = [...id].reduce((sum, one) => sum + one.codePointAt(0)!, 0) % 2 === 0;
  return { shape: id.includes('/') ? 'd' : isEven ? 'b' : 'c', icon: tradeOf(name) };
}

// ---- The form ----

export const EMPTY: SpecialistDraft = { name: '', line: '', text: '', mayChange: false, agent: LIKE_CHAT, model: 'everyday', effortId: 'medium', projectId: null };

export const draftOf = ({ name, line, text, mayChange, agent, model, effortId, projectId }: Specialist): SpecialistDraft => ({ name, line, text, mayChange, agent, model, effortId, projectId });

type Wanted = Pick<SpecialistDraft, 'agent' | 'model' | 'effortId'>;
const STRENGTHS: Record<Strength, string> = { strong: 'Strongest model', everyday: 'Everyday model' };
const isStrength = (model: string): model is Strength => model in STRENGTHS;
const modelsOf = (agents: Agent[], id: string): AgentModel[] => agents.find((one) => one.id === id)?.models ?? [];

export const agentName = (agents: Agent[], id: string) => (id === LIKE_CHAT ? 'Same as your chat' : id === ANOTHER ? 'Different from who wrote the code' : (agents.find((one) => one.id === id)?.name ?? 'An agent that is not there'));
export const modelName = (agents: Agent[], { agent, model }: Wanted) => (isStrength(model) ? STRENGTHS[model] : (modelsOf(agents, agent).find(({ id }) => id === model)?.name ?? model));

/** Those that the model can have. When the agent is not chosen yet, those of any agent. */
export function effortsFor(agents: Agent[], { agent, model }: Wanted): { id: string; name: string }[] {
  const all = agent === LIKE_CHAT || agent === ANOTHER ? agents.flatMap(({ models }) => models) : modelsOf(agents, agent);
  const fitting = all.filter((one) => (isStrength(model) ? one.strength === model : one.id === model));
  // An agent whose models Puffin does not know by strength gives its default.
  const efforts = (fitting.length ? fitting : all).flatMap((one) => one.efforts);
  return efforts.filter((one, index) => efforts.findIndex(({ id }) => id === one.id) === index);
}

const DEFAULT_EFFORT = 'Default effort';
export const effortName = (agents: Agent[], { effortId }: Pick<Wanted, 'effortId'>) =>
  effortId === null ? DEFAULT_EFFORT : (agents.flatMap(({ models }) => models.flatMap(({ efforts }) => efforts)).find(({ id }) => id === effortId)?.name ?? effortId.charAt(0).toUpperCase() + effortId.slice(1));

/** Another agent has other models. */
export const withAgentOf = <T extends Wanted>(draft: T, agent: string): T => ({ ...draft, agent, model: isStrength(draft.model) || draft.agent === agent ? draft.model : 'strong' });

/** “Uses the same agent as your chat · strongest model, high effort · can change files”. */
export function aboutOf(agents: Agent[], one: Specialist): string {
  const agent = one.agent === LIKE_CHAT ? 'the same agent as your chat' : one.agent === ANOTHER ? 'a different agent than the one that wrote the code' : (agents.find(({ id }) => id === one.agent)?.name ?? 'an agent that is not there');
  const model = isStrength(one.model) ? STRENGTHS[one.model].toLowerCase() : modelName(agents, one);
  const effort = one.effortId === null ? DEFAULT_EFFORT.toLowerCase() : `${effortName(agents, one).toLowerCase()} effort`;
  return `Uses ${agent} · ${model}, ${effort} · ${one.mayChange ? 'can change files' : 'cannot change files'}`;
}
