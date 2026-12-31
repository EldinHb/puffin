import { backCommands, toProblem, type OldBranches, type Problem } from '../../protocol/index.ts';
import { engineState, onBack, request } from '../client.ts';
import { isOver } from '../lib/problems.ts';
import { createStore } from '../lib/store.ts';
import { showSnack } from '../shell/state.ts';
import { lookAtBranches } from './branches.ts';
import { afterRemoval, chosenOf, doneWords, keepTicks, rowKey, toggled, withTicks, type Chosen, type OldBranch, type Outcome, type Place, type Ticks } from './clean-up.ts';

// The state of `Clean up branches`, by chat. It outlives the panel: a removal goes on when the panel is not in view.

export interface Named {
  repositoryId: string;
  name: string;
}

export interface Listed {
  /** Stays while it is loaded again. */
  list?: OldBranches;
  /** Why it could not be asked for at all. */
  problem: Problem | null;
  isLoading: boolean;
}

export interface Cleaning {
  isOpen: boolean;
  isConfirming: boolean;
  isRemoving: boolean;
  repositories: Readonly<Record<string, Listed>>;
  ticks: Ticks;
  /** Branches whose tick went away, because they changed. */
  changed: string[];
  /** Why something did not go, by `rowKey`. */
  failed: Readonly<Record<string, Named & { problem: Problem }>>;
  /** Why the removal of a whole repository was refused. */
  refused: Problem | null;
  /** How to get back what Puffin kept: all refs of a branch, also of an earlier removal. */
  kept: (Named & { refs: string[]; commands: string[] })[];
  /** A branch to tick and go to when its repository has answered. */
  wanted: Named | null;
  /** The wanted branch, when the list does not have it. */
  missing: string | null;
  /** Where the focus has to go. */
  goTo: 'heading' | Named | null;
}

const EMPTY: Cleaning = { isOpen: false, isConfirming: false, isRemoving: false, repositories: {}, ticks: {}, changed: [], failed: {}, refused: null, kept: [], wanted: null, missing: null, goTo: null };

export const cleaning = createStore<Readonly<Record<string, Cleaning>>>({});
const of = (chatId: string) => cleaning.get()[chatId] ?? EMPTY;
const change = (chatId: string, make: (now: Cleaning) => Partial<Cleaning>) => cleaning.set((all) => ({ ...all, [chatId]: { ...(all[chatId] ?? EMPTY), ...make(all[chatId] ?? EMPTY) } }));

const repositoriesOf = (chatId: string) => engineState().chats.get(chatId)?.chat.repositories.map(({ repositoryId }) => repositoryId) ?? [];
/** The lists that there are, in the order of the repositories of the chat. */
export const listsOf = (ids: readonly string[], { repositories }: Cleaning) => ids.flatMap((id) => repositories[id]?.list ?? []);

/** By chat and repository, so that an older answer does not take the place of a newer one. */
const asked = new Map<string, number>();

export async function load(chatId: string, repositoryId: string) {
  const key = `${chatId} ${repositoryId}`;
  const mine = (asked.get(key) ?? 0) + 1;
  asked.set(key, mine);
  const set = (make: (now: Listed) => Listed) => change(chatId, ({ repositories }) => ({ repositories: { ...repositories, [repositoryId]: make(repositories[repositoryId] ?? { problem: null, isLoading: false }) } }));
  set((now) => ({ ...now, isLoading: true }));
  try {
    const list = await request('loadOldBranches', { repositoryId });
    if (asked.get(key) !== mine) return;
    set(() => ({ list, problem: null, isLoading: false }));
    arrivedList(chatId, list);
  } catch (error) {
    if (asked.get(key) === mine) set((now) => ({ ...now, problem: toProblem(error), isLoading: false }));
  }
}

function arrivedList(chatId: string, list: OldBranches) {
  change(chatId, (now) => {
    const { ticks, changed } = keepTicks(now.ticks, list);
    const gone = changed.filter((name) => !now.changed.includes(name));
    const next: Partial<Cleaning> = { ticks, changed: [...now.changed, ...gone], isConfirming: now.isConfirming && Object.keys(ticks).length > 0 };
    if (now.wanted?.repositoryId !== list.repositoryId) return next;
    const { name } = now.wanted;
    const branch = list.branches.find((one) => one.name === name);
    if (!branch) return { ...next, wanted: null, missing: name };
    // A tick that just went, because the branch changed, does not come back by itself.
    return { ...next, wanted: null, goTo: now.wanted, ...(!changed.includes(name) && { ticks: withTicks(ticks, list, [branch]) }) };
  });
}

export function loadAll(chatId: string) {
  for (const repositoryId of repositoriesOf(chatId)) void load(chatId, repositoryId);
}

/** With `wanted`, that branch is ticked where it can be. */
export function openCleanUp(chatId: string, wanted: Named | null = null) {
  change(chatId, ({ repositories, isRemoving }) => ({
    isOpen: true,
    wanted,
    missing: null,
    goTo: 'heading',
    // The wanted branch is ticked as the remote says it is now, so what was listed before goes. A removal that goes on needs it.
    ...(wanted && !isRemoving && { isConfirming: false, repositories: Object.fromEntries(Object.entries(repositories).filter(([id]) => id !== wanted.repositoryId)) }),
  }));
  loadAll(chatId);
}

export const closeCleanUp = (chatId: string) => change(chatId, () => ({ isOpen: false, isConfirming: false, ticks: {}, changed: [], failed: {}, refused: null, wanted: null, missing: null, goTo: null }));

export const wentTo = (chatId: string) => change(chatId, () => ({ goTo: null }));

/** What the user ticks or unticks counts, so an answer that is still on its way does not tick those again. */
const unwanted = ({ wanted }: Cleaning, { repositoryId }: OldBranches, branches: OldBranch[]) =>
  wanted?.repositoryId === repositoryId && branches.some(({ name }) => name === wanted.name) ? null : wanted;

export const toggleTick = (chatId: string, list: OldBranches, branch: OldBranch, place: Place) =>
  change(chatId, (now) => (now.isRemoving ? {} : { ticks: toggled(now.ticks, list, branch, place), changed: [], wanted: unwanted(now, list, [branch]) }));

export const tickAll = (chatId: string, list: OldBranches, branches: OldBranch[]) =>
  change(chatId, (now) => (now.isRemoving ? {} : { ticks: withTicks(now.ticks, list, branches), changed: [], wanted: unwanted(now, list, branches) }));

export const askToRemove = (chatId: string) => change(chatId, ({ ticks }) => (Object.keys(ticks).length ? { isConfirming: true, refused: null } : {}));
export const cancelRemove = (chatId: string) => change(chatId, ({ isRemoving }) => (isRemoving ? {} : { isConfirming: false, refused: null }));

/** Removes what is ticked, which is what the confirmation says. */
export async function remove(chatId: string) {
  const now = of(chatId);
  if (now.isRemoving) return;
  const chosen = chosenOf(listsOf(repositoriesOf(chatId), now), now.ticks);
  if (!chosen.length) return;
  change(chatId, () => ({ isRemoving: true, refused: null, changed: [], failed: {} }));
  const outcomes: (Outcome & { repositoryId: string })[] = [];
  const done: Chosen[] = [];
  let refused: Problem | null = null;
  for (const one of chosen) {
    const { repositoryId, address, branches } = one;
    try {
      const answer = await request('removeBranches', { repositoryId, address, branches });
      outcomes.push(...answer.branches.map((outcome) => ({ ...outcome, repositoryId })));
      done.push(one);
      apply(chatId, repositoryId, answer.branches);
    } catch (error) {
      refused = toProblem(error);
    }
  }
  const sent = new Set(done.flatMap(({ repositoryId, branches }) => branches.map(({ name }) => rowKey(repositoryId, name))));
  change(chatId, ({ ticks }) => {
    const left = Object.fromEntries(Object.entries(ticks).filter(([key]) => !sent.has(rowKey(...(JSON.parse(key) as [string, string])))));
    // What was refused as a whole stays ticked, so that it can be tried again.
    return { isRemoving: false, ticks: left, refused, isConfirming: refused !== null && Object.keys(left).length > 0, ...(refused === null && { goTo: 'heading' as const }) };
  });
  if (outcomes.length) showSnack(doneWords(chosen, outcomes));
  for (const { repositoryId } of chosen) void load(chatId, repositoryId);
  void lookAtBranches(chatId);
}

function apply(chatId: string, repositoryId: string, outcomes: Outcome[]) {
  change(chatId, (now) => {
    const listed = now.repositories[repositoryId]!;
    const failed = { ...now.failed };
    let kept = now.kept;
    for (const outcome of outcomes) {
      const { name, problem } = outcome;
      if (problem) failed[rowKey(repositoryId, name)] = { repositoryId, name, problem };
      if (!outcome.kept.length) continue;
      const isStillHere = outcome.here !== 'removed' && listed.list?.branches.find((one) => one.name === name)?.here != null;
      const isSame = (one: Named) => one.repositoryId === repositoryId && one.name === name;
      // Each side of a branch can have its own commits, and go at another time.
      const refs = [...new Set([...(kept.find(isSame)?.refs ?? []), ...outcome.kept])];
      kept = [...kept.filter((one) => !isSame(one)), { repositoryId, name, refs, commands: backCommands(name, refs, isStillHere) }];
    }
    return { failed, kept, repositories: { ...now.repositories, [repositoryId]: { ...listed, list: afterRemoval(listed.list!, outcomes) } } };
  });
}

onBack(() => {
  for (const [chatId, { isOpen, repositories, refused }] of Object.entries(cleaning.get())) {
    if (isOver(refused)) change(chatId, () => ({ refused: null }));
    if (isOpen && Object.values(repositories).some(({ problem }) => isOver(problem))) loadAll(chatId);
  }
});
