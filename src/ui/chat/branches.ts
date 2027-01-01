import { useEffect } from 'react';
import { ProblemError, toProblem, visible, type BranchesOf, type Params, type Problem } from '../../protocol/index.ts';
import { engineState, onBack, onBranches, request, subscribe } from '../client.ts';
import { isRecord } from '../lib/check.ts';
import { sharedStore } from '../lib/saved.ts';
import { createStore, useStore } from '../lib/store.ts';
import { listed } from '../lib/text.ts';
import { forgetUndo, showSnack, type Undo } from '../shell/state.ts';
import { branchesNow, hasMerged } from './branch-words.ts';
import { isAtWork } from './turns.ts';

// The branches that the work of a chat can go to, on which one it goes on, and the name that the user typed for a new one.

/** By chat. Null when the engine cannot say it now. */
export const knownBranches = createStore<Record<string, BranchesOf[] | null | undefined>>({});
/** Chats for which Puffin asks the remotes and GitHub now. */
export const looking = createStore<readonly string[]>([]);
/** How many places show it, by chat. */
const followed = new Map<string, number>();
/** By chat, so that an older answer does not take the place of a newer one. */
const answered = new Map<string, number>();
let count = 0;

async function ask(chatId: string, looks: boolean) {
  const asked = ++count;
  const answer = await request('loadBranches', { chatId, ...(looks && { looks }) }).then(({ repositories }) => repositories, () => null);
  // What the remotes say is newer than any answer that did not ask them, also when that was asked later.
  if (!looks && asked < (answered.get(chatId) ?? 0)) return;
  answered.set(chatId, looks ? ++count : asked);
  const before = knownBranches.get()[chatId];
  // Without asking the remotes nobody knows whether they answer again.
  const next = looks ? answer : answer?.map((one) => ({ ...one, problem: one.problem ?? before?.find(({ repositoryId }) => repositoryId === one.repositoryId)?.problem ?? null }));
  knownBranches.set((now) => ({ ...now, [chatId]: next ?? now[chatId] ?? null }));
}

const looks = new Map<string, Promise<void>>();

/** Asks the remotes and GitHub, once at a time. Such as when the user opens something about it, and after a push. */
export function lookAtBranches(chatId: string): Promise<void> {
  const going = looks.get(chatId);
  if (going) return going;
  looking.set((now) => [...now, chatId]);
  const look = ask(chatId, true).finally(() => {
    looks.delete(chatId);
    looking.set((now) => now.filter((id) => id !== chatId));
  });
  looks.set(chatId, look);
  return look;
}

onBranches((chatId) => followed.has(chatId) && void ask(chatId, false));
onBack(() => {
  for (const chatId of followed.keys()) void ask(chatId, false);
});

/** Undefined until the engine said it. What this computer knows comes at once, and with `looksToo` after it what the remotes say. */
export function useBranches(chatId: string, isWanted: boolean, looksToo = false): BranchesOf[] | null | undefined {
  useEffect(() => {
    if (!isWanted) return;
    const count = followed.get(chatId) ?? 0;
    followed.set(chatId, count + 1);
    const first = count ? Promise.resolve() : ask(chatId, false);
    if (looksToo) void first.then(() => lookAtBranches(chatId));
    return () => {
      const left = followed.get(chatId)! - 1;
      if (left) followed.set(chatId, left);
      else followed.delete(chatId);
    };
  }, [chatId, isWanted, looksToo]);
  return useStore(knownBranches, (all) => all[chatId]);
}

// ---- Going on with another one ----

type Places = Params<'chooseBranch'>['places'];

export interface Refusal {
  /** The branches without which the work that is not accepted yet cannot be there. */
  buildsOn: string[];
  /** Why it did not work for another reason. */
  problem: Problem | null;
}

/** Chats that go to another branch now. */
export const moving = createStore<readonly string[]>([]);
/** What comes of that, by chat. */
const moves = new Map<string, Promise<Refusal | null>>();

/** With null for something separate, from the default branch. Every repository that has the branch goes along, and the others stay. Null when it is done. */
export async function goOnWith(chatId: string, name: string | null): Promise<Refusal | null> {
  const chat = engineState().chats.get(chatId)?.chat;
  if (!chat || moving.get().includes(chatId)) return null;
  const own = chat.repositories.filter(({ worktree, branches }) => worktree && (name === null || branches?.some((one) => one.name === name)));
  const places = own.map(({ repositoryId }) => ({ repositoryId, branch: name }));
  const before = own.map(({ repositoryId, worktree }) => ({ repositoryId, branch: worktree!.target }));
  const refusal = await chooseBranch(chatId, places);
  if (refusal) return refusal;
  const target = engineState().chats.get(chatId)?.chat.repositories.find(({ repositoryId }) => repositoryId === own[0]?.repositoryId)?.worktree?.target;
  const undo = { name: name === null ? 'Go back to the branch from before' : `Go back from ${visible(name)}`, run: () => void goBack(chatId, before) };
  showSnack(name === null ? `Your next message starts from ${visible(target ?? 'the default branch')}` : `Your next message goes on with ${visible(name)}`, undo);
  forgetAfterMessage(chatId, undo);
  return null;
}

export function chooseBranch(chatId: string, places: Places): Promise<Refusal | null> {
  const move = request('chooseBranch', { chatId, places })
    .then(({ buildsOn }) => (buildsOn.length ? { buildsOn, problem: null } : null), (error: unknown) => ({ buildsOn: [], problem: toProblem(error) }))
    .finally(() => {
      moves.delete(chatId);
      moving.set((now) => now.filter((id) => id !== chatId));
    });
  moves.set(chatId, move);
  moving.set((now) => [...now, chatId]);
  return move;
}

/**
 * Before a message of the user goes out in a chat whose branch is merged: it starts something separate first, as the user
 * would by hand. When that is refused, `whenMoved` says so, and the message is not sent.
 */
export function leaveMerged(chatId: string): void {
  const state = engineState().chats.get(chatId);
  if (!state || isAtWork(state)) return;
  const current = branchesNow(state.chat, knownBranches.get()[chatId]).rows.flatMap(({ all }) => all.filter(({ isCurrent }) => isCurrent));
  if (current.length && current.every(hasMerged)) void goOnWith(chatId, null);
}

export const whyNot = ({ buildsOn, problem }: Refusal): Problem => problem ?? { code: 'invalid', message: `The work that is not accepted yet needs ${listed(buildsOn.map(visible))}, so this chat goes on there.`, fix: null };

/** The engine takes no message while the chat goes to another branch. One that was meant for a branch where the chat cannot go is not for the one where it stays, so then this throws. */
export async function whenMoved(chatId: string) {
  const refusal = await moves.get(chatId);
  if (!refusal) return;
  const { code, message, fix } = whyNot(refusal);
  throw new ProblemError(code, `${message} Your message was not sent.`, fix);
}

async function goBack(chatId: string, before: Places) {
  const refusal = await chooseBranch(chatId, before);
  if (refusal) showSnack(whyNot(refusal).message);
}

/** From the next message on the work is there, and undo would take it along. */
function forgetAfterMessage(chatId: string, undo: Undo) {
  const last = engineState().chats.get(chatId)?.turns.at(-1)?.id;
  const stop = subscribe(() => {
    const now = engineState().chats.get(chatId);
    if (now && (!now.loaded || now.turns.at(-1)?.id === last)) return;
    stop();
    forgetUndo(undo);
  });
}

/** Brings the newer commits of the remote into a branch that is not open in the folder of the user. */
export const getNewer = (chatId: string, repositoryId: string, branch: string) => request('getNewerCommits', { chatId, repositoryId, branch });

// ---- The name of a new one ----

/** The chat whose open result asks for the name of a new branch, because the user chose that where another way is the first one. */
export const namingIn = createStore<string | null>(null);

/** The names for a new branch that the user typed and that Accept did not use yet, by chat. A newer result can suggest another one, and this one stays. Kept over a restart. */
export const typedBranches = sharedStore<Record<string, string>>('branch-names', {}, (saved) =>
  isRecord(saved) && Object.values(saved).every((name) => typeof name === 'string') ? (saved as Record<string, string>) : null,
);

/** Without a name, the suggestion counts again. */
export const typeBranch = (chatId: string, name: string) =>
  typedBranches.set((now) => ({ ...Object.fromEntries(Object.entries(now).filter(([id]) => id !== chatId)), ...(name.trim() && { [chatId]: name }) }));
