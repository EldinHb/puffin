import type { Item, Method, Params } from '../../protocol/index.ts';

/**
 * Whether a question ended with exactly this answer, for who lost the connection before the engine said so. Another device can have answered it
 * meanwhile, and then the user may not hear that theirs counted.
 */
export function isSameAnswer<M extends Method>(method: M, given: Params<M>, item: Item): boolean {
  if (!('state' in item) || item.state !== 'answered') return false;
  if (method === 'answerApproval' && item.kind === 'approval') {
    const { allowed, forProject = false, forChat = false, toAuto = false } = given as Params<'answerApproval'>;
    return item.allowed === allowed && item.forProject === forProject && (item.wasForChat ?? false) === forChat && (item.wentToAuto ?? false) === toAuto;
  }
  if (method === 'answerRepository' && item.kind === 'repository') {
    const { answer } = given as Params<'answerRepository'>;
    return answer?.access === item.answer?.access && answer?.forProject === item.answer?.forProject;
  }
  if (method === 'answerLimit' && item.kind === 'limit') return item.raisedTo === (given as Params<'answerLimit'>).limit;
  if (method === 'answerPlan' && item.kind === 'plan') {
    const { modeId, text } = given as Params<'answerPlan'>;
    return item.answer?.modeId === modeId && item.answer.text === (text?.trim() ?? null);
  }
  if (item.kind !== 'question') return false;
  if (method === 'leaveQuestion') return item.settled?.how === 'fine';
  if (method !== 'answerQuestion' || item.settled?.how === 'fine') return false;
  const { choices, text } = given as Params<'answerQuestion'>;
  return item.answer !== null && item.answer.text === (text?.trim() ?? null) && item.answer.choices.length === choices.length && choices.every((one) => item.answer!.choices.includes(one));
}
