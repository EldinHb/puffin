import { z } from 'zod';
import type { AgentTool } from '../plugin-api/index.ts';
import { isUnhurried, ProblemError, type Chat, type QuestionItem, type RepliesTo, type Turn, type WaitingMessage } from '../protocol/index.ts';
import type { Answer } from './agents/agent.ts';
import type { Store } from './store.ts';

// Questions that no agent waits for: it says what it does until there is an answer, and goes on.

const MOST_OPEN = 3;
/** Of a question, in characters: the agent gets it again at each turn while it is open. */
const LONGEST = 1000;

type Settled = NonNullable<QuestionItem['settled']>;

export const openAsks = (store: Store, chatId: string): QuestionItem[] => store.lastItems(chatId).filter(isUnhurried);

export function settle(store: Store, item: QuestionItem, how: Settled['how'], { why = null, answer = null }: { why?: string | null; answer?: Answer | null } = {}) {
  const state = how === 'answered' || how === 'fine' ? 'answered' : 'expired';
  store.putItem({ ...item, state, answer, settled: { how, why, at: Date.now() } });
}

/** With the work of the chat: a yes to that is one to what the agent did meanwhile. */
export function settleAll(store: Store, chatId: string, how: 'accepted' | 'thrown-away') {
  for (const item of openAsks(store, chatId)) settle(store, item, how);
}

/** Those that went when this result was thrown away. What was settled with an earlier result stays so. */
export function reopenWith(store: Store, chatId: string, resultId: string) {
  const items = store.items(chatId);
  const at = items.findIndex(({ id }) => id === resultId);
  const before = items.slice(0, at).findLast((item) => item.kind === 'result' && (item.state === 'accepted' || item.state === 'thrown-away'));
  for (const item of items) if (item.kind === 'question' && item.settled?.how === 'thrown-away' && item.number > (before?.number ?? 0)) reopen(store, item);
}

export const reopen = (store: Store, item: QuestionItem) => store.putItem({ ...item, state: 'open', answer: null, settled: undefined });

/** The questions that were answered in this turn or after it. */
export function answeredSince(store: Store, chatId: string, turn: Turn): Set<string> {
  const items = store.items(chatId);
  return new Set(items.slice(items.findIndex(({ turnId }) => turnId === turn.id)).flatMap((item) => (item.kind === 'text' && item.repliesTo ? [item.repliesTo.itemId] : [])));
}

/** The chat went back to before this turn, so what the user answered or the agent took back since then is open again. It keeps how it was, for `redo`. */
export function undoSince(store: Store, chatId: string, turn: Turn, answered: Set<string>) {
  for (const item of store.items(chatId)) {
    if (item.kind !== 'question' || !item.settled) continue;
    const { how, at } = item.settled;
    if (how === 'answered' ? answered.has(item.id) : how === 'taken-back' && at >= turn.startedAt) store.putItem({ ...item, state: 'open' });
  }
}

/** The turns are back, and with them how these ended. Not when that was in a turn that stays away. */
export function redo(store: Store, chatId: string) {
  const items = store.items(chatId);
  const until = store.lastTurn(chatId)?.endedAt ?? Date.now();
  for (const item of openAsks(store, chatId)) {
    if (item.settled?.how === 'answered' && items.some((one) => one.kind === 'text' && one.repliesTo?.itemId === item.id)) store.putItem({ ...item, state: 'answered' });
    if (item.settled?.how === 'taken-back' && item.settled.at <= until) store.putItem({ ...item, state: 'expired' });
  }
}

/** Work goes on from there, so the turns after it never come back, and how a question ended in them does not count. */
export function forgetUndone(store: Store, chatId: string) {
  for (const item of openAsks(store, chatId)) if (item.settled) reopen(store, item);
}

/** The answer as the user would write it. */
export const inOneLine = ({ choices, text }: Answer) => [...choices, ...(text ? [text] : [])].join(', ');

/** Above the words of the user, for the agent. */
export function aboutReply(store: Store, { itemId, text }: RepliesTo): string {
  const item = store.item(itemId);
  if (item?.kind !== 'question') return `The user replies to this, from earlier in this conversation:\n${quoted(text)}`;
  return `The user answers your question:\n${quoted(text)}${item.meanwhile ? `\nUntil now you did this: ${item.meanwhile} Change that where the answer asks for it.` : ''}`;
}

const quoted = (text: string) => text.split('\n').map((line) => `> ${line}`).join('\n');

/** What an answer is as a message. */
export const replyTo = (item: QuestionItem): Pick<WaitingMessage, 'repliesTo'> => ({ repliesTo: { itemId: item.id, text: item.question } });

/** For the agent, at each new turn. */
export function aboutAsks(store: Store, chat: Chat): string {
  const open = openAsks(store, chat.id).map(({ id, question, meanwhile }) => `- ${JSON.stringify(question)} (id ${id}). Until then: ${JSON.stringify(meanwhile)}`);
  return [
    'Do not put a question to the user only in your text, where they may miss it. When you can go on without the answer, use the tool ask_without_waiting. Only when you cannot, use the one that waits.',
    ...(open.length ? [`These questions of yours are still open:\n${open.join('\n')}\nWhen one is not needed any more, also because the user said it in other words, take it back with take_back_question. All others are settled.`] : []),
  ].join('\n');
}

/** `add` puts the question in the chat and returns its id. `signal`: after Stop the agent changes nothing here any more. */
export const askTools = (store: Store, chatId: string, add: (item: Omit<QuestionItem, 'id' | 'chatId' | 'turnId' | 'number' | 'createdAt'>) => string, signal: AbortSignal): AgentTool[] => [
  tool(
    'ask_without_waiting',
    `Asks the user a question and lets you go on at once. Use it when you can go on without the answer, with a choice that is easy to change later. Say what you do until there is an answer. The answer comes as a message of the user, maybe much later. At most ${MOST_OPEN} can be open.`,
    {
      question: z.string().trim().min(1).describe(`At most ${LONGEST} characters.`),
      options: z.array(z.object({ label: z.string().min(1), description: z.string().nullable().default(null) })).default([]).describe('Answers to choose from. The user can always write another one.'),
      multiple: z.boolean().default(false).describe('The user may choose more than one.'),
      meanwhile: z.string().trim().min(1).max(300).describe('What you do until there is an answer, as one sentence for the user: "I keep them for 30 days."'),
    },
    (asked) => {
      if (asked.question.length > LONGEST) throw new ProblemError('invalid', `Your question has ${asked.question.length} characters, and ${LONGEST} is the most. The user did not get it.`, 'Make it shorter: ask only what the user has to choose, and put the rest in your text.');
      const open = openAsks(store, chatId);
      if (open.length >= MOST_OPEN) {
        throw new ProblemError('invalid', `${MOST_OPEN} of your questions are open already: ${open.map(({ id, question }) => `${JSON.stringify(question)} (id ${id})`).join(', ')}.`, 'Decide this one yourself and tell the user what you chose, or take one back that is not needed any more.');
      }
      return `The user sees your question. Its id is ${add({ kind: 'question', ...asked, state: 'open', answer: null })}. Do not wait: go on as you said.`;
    },
  ),
  tool(
    'take_back_question',
    'Takes back a question that you asked with ask_without_waiting and that is not needed any more. Use it also when the user answered it in other words.',
    { id: z.string().min(1), reason: z.string().trim().min(1).max(300).describe('Why it is not needed any more, as one sentence for the user.') },
    ({ id, reason }) => {
      signal.throwIfAborted();
      const item = openAsks(store, chatId).find((one) => one.id === id);
      if (item) {
        settle(store, item, 'taken-back', { why: reason });
        return 'The question is taken back.';
      }
      const known = store.item(id);
      if (known?.kind !== 'question' || known.chatId !== chatId) throw new ProblemError('not-found', 'You have no question with this id.');
      return known.settled?.how === 'answered' ? 'The user answered it already. The answer comes as a message.' : 'This question is settled already.';
    },
  ),
];

const tool = <Shape extends z.ZodRawShape>(name: string, description: string, input: Shape, call: (given: z.infer<z.ZodObject<Shape>>) => string): AgentTool => ({
  name,
  description,
  input,
  call: (given) => new Promise((resolve) => void resolve(call(given))),
});
