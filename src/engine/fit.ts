import { chosenFor, EFFORTS, ProblemError, Strength, visible, type Agent, type AgentModel, type Choice, type Fit, type Specialist } from '../protocol/index.ts';

// The lead can choose the model and effort of a specialist to fit the task, but never its agent. Where the user answers a card it can
// go up and down. Where nobody is asked, as in a team that starts by itself and in a look, it can only go down from the setting.

/** What the lead asks for one member or look. Without `model` and `effort` it is the setting. */
export interface Wish {
  model?: Strength | null | undefined;
  /** The id of an effort. */
  effort?: string | null | undefined;
  why?: string | null | undefined;
}

/** In characters. */
export const LONGEST_WHY = 60;

/** Told to a lead with the tools in which it can choose. */
export const fitWords = (onlyDown: boolean) =>
  `Leave it out when the setting fits. Go lower for small or mechanical work${onlyDown ? '. Here nobody is asked, so you cannot go higher than the setting.' : ', and higher only for what is really hard.'} The user sees what you chose, and why.`;

/** Also true when nobody can tell, such as of the default that an agent does not name. */
export function isAbove(effort: string | null, than: string | null): boolean {
  if (effort === than) return false;
  const [one, other] = [EFFORTS.indexOf(effort ?? ''), EFFORTS.indexOf(than ?? '')];
  return one < 0 || other < 0 || one > other;
}

/** What a member had, which one who takes over may not go above. */
export interface Had {
  /** Of its model. Undefined when nobody knows where that one stands. */
  strength: Strength | undefined;
  /** Null when nobody knows what it worked with. */
  effortId: string | null;
}

const least = ({ efforts }: Pick<AgentModel, 'efforts'>) => efforts.map(({ id }) => id).filter((id) => EFFORTS.includes(id)).sort((a, b) => EFFORTS.indexOf(a) - EFFORTS.indexOf(b))[0] ?? null;

/**
 * Whether one who takes over with this model and effort does not go above what the member had. Of a model without a strength nobody can
 * tell, so it counts as above. When the member had such a one, only an everyday model is taken: never the strong one, and never another
 * unknown one. When nobody knows its effort, only the least there is.
 */
export function isWithin(model: Pick<AgentModel, 'strength' | 'efforts'>, effortId: string | null, had: Had): boolean {
  const isModel = model.strength === 'everyday' || (model.strength === 'strong' && had.strength === 'strong');
  if (!isModel || !model.efforts.length) return isModel;
  return had.effortId === null ? effortId !== null && effortId === least(model) : !isAbove(effortId, had.effortId);
}

/** The model and effort with which an agent takes over: the strongest within `had`. Null when it has none that surely is. */
export function takeOver({ models }: Pick<Agent, 'models'>, had: Had): { modelId: string; effortId: string | null } | null {
  for (const strength of had.strength === 'strong' ? (['strong', 'everyday'] as const) : (['everyday'] as const)) {
    const model = models.find((one) => one.strength === strength);
    if (!model) continue;
    const ids = model.efforts.map(({ id }) => id);
    const effortId = !ids.length ? null : had.effortId === null ? least(model) : ids.includes(had.effortId) ? had.effortId : (ids.filter((id) => !isAbove(id, had.effortId)).sort((a, b) => EFFORTS.indexOf(b) - EFFORTS.indexOf(a))[0] ?? null);
    if (isWithin(model, effortId, had)) return { modelId: model.id, effortId };
  }
  return null;
}

const isStrength = (model: string): model is Strength => Strength.options.some((one) => one === model);
const either = (all: string[]) => (all.length > 1 ? `${all.slice(0, -1).join(', ')} or ${all.at(-1)!}` : all[0]!);

/**
 * The model and effort that a member gets, from what the setting gives now (`usual`, of `chosenFor`, with its `agent`) and what the
 * lead asks. What is not allowed is refused and never made less, because the reason of the lead would then not be true.
 */
export function fitted(
  name: string,
  specialist: Pick<Specialist, 'model' | 'effortId'>,
  usual: Pick<Choice, 'modelId' | 'effortId'>,
  agent: Pick<Agent, 'name' | 'models'>,
  wish: Wish,
  onlyDown: boolean,
): Pick<Choice, 'modelId' | 'effortId'> & { fit?: Fit } {
  const no = (message: string) => new ProblemError('invalid', message);
  const same = { modelId: usual.modelId, effortId: usual.effortId };
  if (!wish.model && !wish.effort) return same;
  const why = wish.why?.trim();
  if (!why) throw no(`Say in a few words why ${name} gets another model or effort than it has: the user reads that.`);
  if (why.length > LONGEST_WHY) throw no(`The reason for ${name} has ${why.length} characters, and ${LONGEST_WHY} is the most.`);
  const current = agent.models.find(({ id }) => id === usual.modelId);
  if (!current) throw no(`${agent.name} has no models to choose from now. Leave model and effort out for ${name}.`);

  let model = current;
  if (wish.model && wish.model !== current.strength) {
    if (!isStrength(specialist.model)) throw no(`The user chose one model for ${name}, so it gets no other. Leave model out. You can still ask for an effort.`);
    const wanted = agent.models.find(({ strength }) => strength === wish.model);
    if (!wanted) throw no(`${agent.name} has no ${wish.model} model, so ${name} keeps ${current.name}. Leave model out.`);
    if (onlyDown && !(current.strength === 'strong' && wish.model === 'everyday')) throw no(`Nobody is asked here, so ${name} can only go lower, and ${current.name} is the most it gets. Leave model out.`);
    model = wanted;
  }

  if (wish.effort && !model.efforts.length) throw no(`${model.name} has no choice of effort, so there is none to ask for. Leave effort out for ${name}.`);
  if (wish.effort && !model.efforts.some(({ id }) => id === wish.effort)) throw no(`${model.name} does not have the effort “${visible(wish.effort)}”. There is: ${either(model.efforts.map(({ id }) => id))}.`);
  // Another model goes by the setting again, as `chosenFor` does.
  const effortId = !model.efforts.length ? null : wish.effort ? wish.effort : model === current ? usual.effortId : model.efforts.some(({ id }) => id === specialist.effortId) ? specialist.effortId : model.defaultEffortId;

  if (onlyDown && model.efforts.length && isAbove(effortId, usual.effortId)) {
    const can = model.efforts.flatMap(({ id }) => (isAbove(id, usual.effortId) ? [] : [id]));
    const most = usual.effortId === null || !EFFORTS.includes(usual.effortId) ? null : usual.effortId;
    const instead = wish.effort ? 'leave effort out' : 'leave model out';
    if (most === null) throw no(`Puffin cannot tell whether that is more effort than ${name} has now, and nobody is asked here, so it counts as more. ${instead.charAt(0).toUpperCase() + instead.slice(1)}.`);
    const what = wish.effort ? '' : ` ${model.name} would give it ${effortId ?? 'the default of the agent'} without a word from you.`;
    throw no(`Nobody is asked here, so ${name} can only go lower, and ${most} effort is the most it gets.${what} ${can.length ? `Ask for the effort ${either(can)}, or ${instead}.` : `${model.name} has no effort that low, so leave model out.`}`);
  }

  if (model.id === usual.modelId && effortId === usual.effortId) return same;
  return { modelId: model.id, effortId, fit: { why: visible(why), usual: same } };
}

/**
 * What a specialist gets now and what the lead can ask for, for the description of a tool. Undefined when nobody can tell.
 * The arguments are those of `chosenFor`.
 */
export function hasWords(specialist: Pick<Specialist, 'agent' | 'model' | 'effortId' | 'mayChange'>, chat: Choice, agents: Agent[], makers: string[], cannot: { agentId: string; why: string }[], onlyDown: boolean): string | undefined {
  if (!agents.some(({ id }) => id === chat.agentId)) return undefined;
  const usual = chosenFor(specialist, chat, agents, makers, cannot);
  const agent = agents.find(({ id }) => id === usual.agentId)!;
  const current = agent.models.find(({ id }) => id === usual.modelId);
  if (!current) return undefined;
  const effortsOf = ({ efforts }: AgentModel) => {
    const can = efforts.flatMap(({ id }) => (onlyDown && isAbove(id, usual.effortId) ? [] : [id]));
    return !efforts.length ? 'no choice of effort' : can.length ? `can be ${either(can)}` : 'no other effort here';
  };
  const effort = current.efforts.length ? `effort ${usual.effortId ?? 'of the agent'}, ${effortsOf(current)}` : effortsOf(current);
  if (!isStrength(specialist.model)) return `${current.name}, which the user chose: no other model; ${effort}`;
  const others = Strength.options.filter((one) => one !== current.strength && (!onlyDown || (current.strength === 'strong' && one === 'everyday'))).map((strength) => {
    const other = agent.models.find((one) => one.strength === strength);
    return other ? `as ${strength}: ${effortsOf(other)}` : `no ${strength} model`;
  });
  return [`${current.strength ? `${current.strength} model` : current.name}`, effort, ...others].join('; ');
}
