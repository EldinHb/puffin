import { toProblem, type ChangedRepository, type ChatState, type Chat, type Problem, type Repository, type ResultItem } from '../../protocol/index.ts';
import { engineState, request } from '../client.ts';
import { focusInside } from '../lib/focus.ts';
import { createStore } from '../lib/store.ts';
import { plural } from '../lib/text.ts';
import { activeTab, findTab } from '../panes/workspace.ts';
import { say, showSnack } from '../shell/state.ts';
import { attempt, setProblem } from './actions.ts';
import { addToDraft, drafts, setDraft } from './drafts.ts';

// What can be done with finished work: Accept, throwing away, bringing back, and rewinding.

/** What goes on with a result, or went wrong with it. Shown in its card, by the id of the item. */
export const dealings = createStore<Record<string, { isBusy: boolean; problem: Problem | null } | undefined>>({});

/**
 * The result that a card or a tab is about. When the agent went on, that is the newer one, which holds
 * everything. After a rewind it is the last one that is left.
 */
export function resultOf(chat: ChatState | undefined, itemId: string): ResultItem | undefined {
  const own = chat?.items.findLast((item) => item.id === itemId);
  if (own?.kind === 'result' && own.state !== 'replaced') return own;
  const all = chat?.items.filter((item) => item.kind === 'result') ?? [];
  // The newer one comes a moment after the older one is replaced.
  return all.findLast(({ state }) => state !== 'replaced') ?? all.at(-1);
}

async function deal(result: ResultItem, done: string | null, work: () => Promise<unknown>) {
  if (dealings.get()[result.id]?.isBusy) return;
  const set = (isBusy: boolean, problem: Problem | null) => dealings.set((now) => ({ ...now, [result.id]: { isBusy, problem } }));
  set(true, null);
  try {
    await work();
    set(false, null);
    if (done) say(done);
    // The button that had the focus is gone.
    if (activeTab().about === result.chatId) focusInside(activeTab().id);
  } catch (error) {
    set(false, toProblem(error));
  }
}

const naming = ({ chatId, turnId, id }: ResultItem) => ({ chatId, turnId, itemId: id });

export const accept = (result: ResultItem) => deal(result, 'Accepted', () => request('acceptResult', naming(result)));

/** The agent takes the newer commits in and solves what clashes. A new result comes from that. */
export const solve = (result: ResultItem) => deal(result, null, () => request('solveConflict', naming(result)));

export const bringBack = (result: ResultItem) => deal(result, 'The changes are back', () => request('bringBackResult', naming(result)));

export const throwAway = (result: ResultItem) =>
  deal(result, null, async () => {
    await request('throwAwayResult', naming(result));
    const undo = async () => {
      try {
        await request('bringBackResult', naming(result));
      } catch (error) {
        showSnack(toProblem(error).message);
      }
    };
    showSnack('Changes thrown away.', { name: 'Bring back the changes', run: () => void undo() });
  });

/** What the user wrote in the message that a chat was rewound to, by chat. */
const taken = new Map<string, string>();

export async function rewind(chatId: string, turnId: string) {
  await attempt(chatId, async () => {
    const { text } = await request('rewind', { chatId, turnId });
    taken.set(chatId, text);
    addToDraft(chatId, text);
    say('Chat and code are back to before that message');
    focusInside(findTab('chat', chatId)?.id ?? activeTab().id);
  });
}

export async function undoRewind(chatId: string) {
  await attempt(chatId, async () => {
    await request('undoRewind', { chatId });
    if (drafts.get()[chatId] === taken.get(chatId)) setDraft(chatId, '');
    setProblem(chatId, undefined);
    focusInside(findTab('chat', chatId)?.id ?? activeTab().id);
  });
}

// ---- In words ----

const list = (words: string[]) => words.join(', ').replace(/, ([^,]*)$/, ' and $1');

/** The branch that Accept brings everything into, or null when there is not one for all. */
export function targetOf(chat: Chat | undefined, { repositories }: ResultItem): string | null {
  const targets = new Set(repositories.map((one) => chat?.repositories.find(({ repositoryId }) => repositoryId === one.repositoryId)?.worktree?.target ?? null));
  return targets.size === 1 ? [...targets][0]! : null;
}

/** What the user should know before Accept, per repository. `isFirst`: this is the first result of the chat. */
export function goodToKnow({ repositoryId, tests, gaps, skippedHooks }: ChangedRepository, chat: Chat, repository: Repository | undefined, isFirst: boolean): string[] {
  const copy = chat.repositories.find((one) => one.repositoryId === repositoryId)?.worktree;
  const without = copy && isFirst ? [...(copy.uncommitted ? [`your ${plural(copy.uncommitted, 'uncommitted change')}`] : []), ...copy.missing] : [];
  return [
    ...(tests || repository?.test ? [] : ['No tests ran, because this project has no test command.']),
    ...(gaps.includes('submodules') ? ['Accept leaves out changes inside submodules.'] : []),
    ...(gaps.includes('changing-files') ? ['Accept may leave out files that kept changing at the end of the work.'] : []),
    ...(skippedHooks.length ? [`Accept does not run your ${list(skippedHooks)} ${skippedHooks.length === 1 ? 'hook' : 'hooks'}.`] : []),
    ...(without.length ? [`The agent worked in a copy, without ${list(without)}.`] : []),
  ];
}

export const isFirstResult = (result: ResultItem) => engineState().chats.get(result.chatId)?.items.find(({ kind }) => kind === 'result')?.id === result.id;
