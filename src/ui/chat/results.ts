import { Attachment, chatStatus, ProblemError, Source, sourcesOf, toProblem, type ChatState, type Problem, type ResultItem } from '../../protocol/index.ts';
import { engineState, onBack, request, showItem, subscribe } from '../client.ts';
import { isRecord } from '../lib/check.ts';
import { focusInside } from '../lib/focus.ts';
import { isOver } from '../lib/problems.ts';
import { sharedStore } from '../lib/saved.ts';
import { createStore } from '../lib/store.ts';
import { activeTab, findTab } from '../panes/workspace.ts';
import { forgetUndo, say, showSnack, type Undo } from '../shell/state.ts';
import { attempt, setProblem } from './actions.ts';
import { addToDraft, drafts, setDraft } from './drafts.ts';
import { filesOf, returnFiles, setFiles } from './files.ts';
import { chooseBranch, typeBranch } from './branches.ts';
import { linksOf, returnLinks, setLinks } from './linked.ts';
import { changedMessages, forgetMessages, markUnused } from './messages.ts';
import { tellReplaced } from './replaced.ts';
import { isWorking } from './turns.ts';

// What can be done with finished work: Accept, throwing away, bringing back, and rewinding.

interface Dealing {
  isBusy: boolean;
  /** What to call it, once it takes long enough to read that. */
  name: string | null;
  problem: Problem | null;
}

/** What goes on with a result, or went wrong with it. Shown in its card, by the id of the item. */
export const dealings = createStore<Record<string, Dealing | undefined>>({});
onBack(() => dealings.set((now) => Object.fromEntries(Object.entries(now).filter(([, dealing]) => !isOver(dealing?.problem)))));

const SOON = 300;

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

/** Whether something is wrong with the result of a chat, for the places that show it by an icon only. */
export const hasResultProblem = (chat: ChatState | undefined) => chat !== undefined && chatStatus(chat).icon === 'problem';

async function deal(result: ResultItem, name: string, done: string | null, work: () => Promise<unknown>) {
  if (dealings.get()[result.id]?.isBusy) return;
  const set = (dealing: Dealing) => dealings.set((now) => ({ ...now, [result.id]: dealing }));
  set({ isBusy: true, name: null, problem: null });
  const timer = setTimeout(() => set({ isBusy: true, name, problem: null }), SOON);
  const end = (problem: Problem | null) => {
    clearTimeout(timer);
    set({ isBusy: false, name: null, problem });
  };
  try {
    await work();
    end(null);
    if (done) say(done);
    // The button that had the focus is gone.
    if (activeTab().about === result.chatId) focusInside(activeTab().id);
  } catch (error) {
    const problem = toProblem(error);
    end(problem);
    if (problem.code === 'busy') forgetSoon(result, problem);
  }
}

const BUSY = 15_000;

/** What something else was doing is over when the chat changes. When nothing tells that, the user can just try again. */
function forgetSoon({ chatId, id }: ResultItem, problem: Problem) {
  const before = engineState().chats.get(chatId);
  const forget = () => {
    clearTimeout(timer);
    stop();
    dealings.set((now) => (now[id]?.problem === problem ? { ...now, [id]: undefined } : now));
  };
  const timer = setTimeout(forget, BUSY);
  const stop = subscribe(() => engineState().chats.get(chatId) !== before && forget());
}

export const naming = ({ chatId, turnId, id }: ResultItem) => ({ chatId, turnId, itemId: id });

type Sent = ReturnType<typeof changedMessages>;

/** What ends looking at the messages of the last Accept, by chat. */
const looking = new Map<string, () => void>();

/** Sees whether the engine takes the messages of this Accept back. That can be told after the reply, so it looks until the next Accept. */
function followMessages({ chatId, id, repositories }: ResultItem, sent: Sent) {
  looking.get(chatId)?.();
  looking.delete(chatId);
  if (!sent.length) return;
  const taken = new Set<string>();
  const stop = subscribe(() => {
    const item = engineState().chats.get(chatId)?.items.find((one) => one.id === id);
    if (item?.kind !== 'result') return;
    for (const { repositoryId, message } of sent) {
      const now = item.repositories.find((one) => one.repositoryId === repositoryId)?.message;
      const before = repositories.find((one) => one.repositoryId === repositoryId)!.message;
      if (now === message) taken.add(repositoryId);
      else if (now === before && taken.delete(repositoryId)) markUnused(chatId, repositoryId, before, message);
    }
  });
  looking.set(chatId, stop);
}

/** Into the branch where the work began, or into a new one, which leaves the branch and the files of the user as they are. `below`: the branches of this chat whose commits the new one has too, as the card said. */
export const accept = (result: ResultItem, newBranch?: string, below: string[] = []) =>
  deal(result, 'Accepting', 'Accepted', async () => {
    // The rest goes where the first part went.
    const into = newBranch ?? result.repositories.find(({ accepted }) => accepted?.isNewBranch)?.accepted?.branch;
    const buildsOn = into && !newBranch ? belowRest(result) : below; // For the rest the user said it with the first part.
    const messages = changedMessages(result);
    followMessages(result, messages);
    await request('acceptResult', { ...naming(result), messages, ...(into && { newBranch: into, ...(buildsOn.length && { buildsOn }) }) }).catch((error: unknown) => {
      // The engine keeps this with the result, unless the disk is too full for that as well. It has to show all the same.
      if (error instanceof ProblemError && error.problem.code === 'disk-full' && result.state === 'open') showItem({ ...result, problem: error.problem });
      throw error;
    });
    forgetMessages(result.chatId);
    typeBranch(result.chatId, '');
    setProblem(result.chatId, undefined); // Such as that this had to be finished first.
  });

/** The branches of the chat on which what is not accepted yet stands. */
function belowRest({ chatId, repositories }: ResultItem): string[] {
  const waiting = repositories.filter(({ accepted }) => !accepted).map(({ repositoryId }) => repositoryId);
  const chat = engineState().chats.get(chatId)?.chat;
  return [...new Set((chat?.repositories ?? []).flatMap(({ repositoryId, worktree, branches }) => (waiting.includes(repositoryId) && branches?.some(({ name }) => name === worktree?.target) ? [worktree!.target!] : [])))];
}

/** Puts the work that is not accepted yet on another branch of the chat, or with null on the default one. The branches without which it cannot be there, or null when it did not work. */
export async function moveTo(result: ResultItem, branch: string | null): Promise<string[] | null> {
  let missing: string[] | null = null;
  await deal(result, 'Putting it on another branch', null, async () => {
    const places = result.repositories.map(({ repositoryId }) => ({ repositoryId, branch }));
    const refusal = await chooseBranch(result.chatId, places);
    if (refusal?.problem) throw new ProblemError(refusal.problem.code, refusal.problem.message, refusal.problem.fix);
    missing = refusal?.buildsOn ?? [];
    renew(result);
    if (!missing.length) say('The work is there now. Look at it, then accept.');
  });
  return missing;
}

/** How often a result became something else under the same id, so that its lines are read again. */
export const renewed = createStore<Record<string, number | undefined>>({});
const renew = ({ id }: ResultItem) => renewed.set((now) => ({ ...now, [id]: (now[id] ?? 0) + 1 }));

/** Puts the work on the branch as it is now. The agent solves what clashes, and a new result comes from that. Without a clash this one changes. */
export const solve = (result: ResultItem) => {
  const isUnseen = engineState().chats.get(result.chatId)?.turns.at(-1)?.isUnseen;
  return deal(result, isUnseen ? 'Looking at the copy' : 'Getting the newer commits', null, async () => {
    await request('solveConflict', naming(result));
    renew(result);
    const chat = engineState().chats.get(result.chatId);
    if (chat && !isWorking(chat)) say(isUnseen ? 'The result has all of the work now' : 'The work is up to date now');
  });
};

/** The user solved what clashed in the copy. */
export const lookAgain = (result: ResultItem) =>
  deal(result, 'Looking at the copy', null, async () => {
    await request('lookAgain', naming(result));
    renew(result);
    const problem = resultOf(engineState().chats.get(result.chatId), result.id)?.problem;
    // The same words as before would look as if nothing happened.
    if (problem) throw new ProblemError(problem.code, `Puffin looked again. ${problem.message}`, problem.fix);
    say('Nothing clashes any more');
  });

export const bringBack = (result: ResultItem) => deal(result, 'Bringing the changes back', 'The changes are back', () => askBack(result));

async function askBack(result: ResultItem) {
  const { saved } = await request('bringBackResult', naming(result));
  tellReplaced(result.chatId, saved);
}

export const throwAway = (result: ResultItem) =>
  deal(result, 'Throwing away', null, async () => {
    await request('throwAwayResult', naming(result));
    const bringItBack = async () => {
      try {
        await askBack(result);
      } catch (error) {
        showSnack(toProblem(error).message);
      }
    };
    const undo = { name: 'Bring back the changes', run: () => void bringItBack() };
    showSnack('Changes thrown away.', undo);
    forgetWhenGone(result, undo);
  });

/** The card can bring the changes back too, and new work makes it impossible. Then there is nothing to undo. */
function forgetWhenGone({ chatId, id }: ResultItem, undo: Undo) {
  let couldBefore = false; // The change may come before or after the reply.
  const look = () => {
    const item = engineState().chats.get(chatId)?.items.find((one) => one.id === id);
    if (item?.kind !== 'result') return; // Not known now, such as while connecting again.
    if (couldBefore && !item.canBringBack) {
      stop();
      forgetUndo(undo);
    }
    couldBefore = item.canBringBack;
  };
  const stop = subscribe(look);
  look();
}

interface Taken {
  text: string;
  files: Attachment[];
  sources: Source[];
}

/** What a rewind put in the message box, by chat. An undo takes it out again, also after a restart. */
const taken = sharedStore<Record<string, Taken>>('taken', {}, (saved) =>
  isRecord(saved) ? Object.fromEntries(Object.entries(saved).flatMap(([id, one]) => (isRecord(one) && typeof one.text === 'string' ? [[id, { text: one.text, files: Attachment.array().safeParse(one.files).data ?? [], sources: Source.array().safeParse(one.sources).data ?? [] }]] : []))) : null,
);

/** Only of chats whose rewind can still be undone. */
const setTaken = (chatId: string, one: Taken) =>
  taken.set((now) => ({ ...Object.fromEntries(Object.entries(now).filter(([id]) => typeof engineState().chats.get(id)?.chat.rewoundAt === 'number')), [chatId]: one }));

export async function rewind(chatId: string, turnId: string) {
  const before = engineState().chats.get(chatId);
  const asked = before?.items.find((item) => item.turnId === turnId && item.kind === 'text' && item.from === 'user');
  const giveBack = ({ text, files = [], sources = [] }: { text: string; files?: Attachment[] | undefined; sources?: Source[] | undefined }) => {
    setTaken(chatId, { text, files, sources });
    addToDraft(chatId, text);
    returnFiles(chatId, files);
    returnLinks(chatId, sources);
    focusInside(findTab('chat', chatId)?.id ?? activeTab().id);
  };
  await attempt(chatId, async () => {
    try {
      giveBack(await request('rewind', { chatId, turnId }));
      say('Chat and code are back to before that message');
    } catch (error) {
      // The chat can be rewound although the files are not back yet. What the user wrote is not in it any more then.
      const now = engineState().chats.get(chatId);
      if (asked?.kind === 'text' && now && now.chat.rewoundAt !== before!.chat.rewoundAt) giveBack({ ...asked, sources: sourcesOf(asked) });
      throw error;
    }
  });
}

export async function undoRewind(chatId: string) {
  await attempt(chatId, async () => {
    const { saved } = await request('undoRewind', { chatId });
    tellReplaced(chatId, saved);
    const back = taken.get()[chatId];
    if (back && (drafts.get()[chatId] ?? '') === back.text) setDraft(chatId, '');
    if (back) setLinks(chatId, linksOf(chatId).filter(({ url }) => !back.sources.some((one) => one.url === url)));
    if (back) setFiles(chatId, filesOf(chatId).filter(({ id }) => !back.files.some((one) => one.id === id)));
    setProblem(chatId, undefined);
    focusInside(findTab('chat', chatId)?.id ?? activeTab().id);
  });
}
