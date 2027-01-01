import type { git as contract, GitFile, GitState, PushPlan } from '../../../plugins/git/contract.ts';
import { toProblem, visible, type KeptCommit, type Problem } from '../../../protocol/index.ts';
import type { SavedFile } from '../../chat/replaced.ts';
import { fileKey, wanted } from '../../changes/open.ts';
import { onBack } from '../../client.ts';
import { isRecord } from '../../lib/check.ts';
import { drawNow } from '../../lib/focus.ts';
import { isOver } from '../../lib/problems.ts';
import { sharedStore } from '../../lib/saved.ts';
import { createStore, useStore } from '../../lib/store.ts';
import { plural } from '../../lib/text.ts';
import { openTab } from '../../panes/workspace.ts';
import { say, showSnack } from '../../shell/state.ts';
import { nameOf } from '../files/files.ts';
import { linkTo, sharedTopic } from '../link.ts';

// The user's own repositories. What they are comes from the engine; here is what the user is doing with them.

export const link = linkTo<typeof contract>('git');
export const states = sharedTopic(link, 'state');
export const DIFF = 'git.diff';

export const stateOf = (repositoryId: string) => states.seen({ repositoryId }).value;

type Work = 'commit' | 'push' | 'pull' | 'fetch' | 'other';

/** What went wrong, and which way on the list offers besides what the words say. */
interface Trouble {
  problem: Problem;
  /** With `push` this looks like it has a key in it, and goes when the user means that. */
  way: 'bring-together' | 'pull' | 'push' | { push: PushPlan } | null;
}

interface Doing {
  work: Work | null;
  trouble: Trouble | null;
  /** What the user saved in the same moment, and where that is now. The engine tells it once. */
  saved: SavedFile[];
  /** What a push would do, while the user is asked. */
  plan: PushPlan | null;
  isNamingBranch: boolean;
  /** Ticks that git does not know of yet, by path, and the file as it was then. */
  ticks: Record<string, { file: GitFile; isStaged: boolean }>;
}

const NOTHING: Doing = { work: null, trouble: null, saved: [], plan: null, isNamingBranch: false, ticks: {} };
const doing = createStore<Record<string, Doing>>({});
const of = (repositoryId: string) => doing.get()[repositoryId] ?? NOTHING;
export const useDoing = (repositoryId: string) => useStore(doing, (all) => all[repositoryId] ?? NOTHING);

export const change = (repositoryId: string, next: Partial<Doing>) => doing.set((all) => ({ ...all, [repositoryId]: { ...of(repositoryId), ...next } }));

onBack(() => {
  for (const [id, { trouble }] of Object.entries(doing.get())) if (isOver(trouble?.problem)) change(id, { trouble: null });
});

/** What goes on in each repository, and what waits for it. */
const queues = new Map<string, Promise<unknown>>();

/** One thing at a time in a repository; the next waits. False when it did not work. A second click on what goes on already does nothing. */
function act(repositoryId: string, work: Work, run: () => Promise<{ saved?: SavedFile[] } | void>, wayOf?: (problem: Problem) => Trouble['way']): Promise<boolean> {
  if (work !== 'other' && of(repositoryId).work === work) return Promise.resolve(false);
  const mine = (queues.get(repositoryId) ?? Promise.resolve()).then(() => doNow(repositoryId, work, run, wayOf));
  queues.set(repositoryId, mine);
  return mine;
}

async function doNow(...[repositoryId, work, run, wayOf = () => null]: Parameters<typeof act>): Promise<boolean> {
  change(repositoryId, { work, trouble: null });
  try {
    const saved = (await run())?.saved ?? [];
    change(repositoryId, { work: null, saved: [...of(repositoryId).saved, ...saved] });
    return true;
  } catch (error) {
    const problem = toProblem(error);
    change(repositoryId, { work: null, trouble: { problem, way: wayOf(problem) } });
    return false;
  }
}

// ---- Files ----

const isTicked = ({ staged }: GitFile) => staged !== 'no';

/** The files as the user left them: a tick shows at once, and git follows. */
export const ticked = (files: GitFile[], ticks: Doing['ticks']): GitFile[] =>
  files.map((file) => {
    const tick = ticks[file.path];
    return tick && tick.file.staged === file.staged && tick.file.version === file.version ? { ...file, staged: tick.isStaged ? 'yes' : 'no' } : file;
  });

/** By then git has told. Something that a tick cannot change shows as it is again. */
const TICK_LASTS = 1500;

export async function tick(repositoryId: string, files: GitFile[], isStaged: boolean) {
  const own = Object.fromEntries(files.map((file) => [file.path, { file: stateOf(repositoryId)?.files.find(({ path }) => path === file.path) ?? file, isStaged }]));
  const forget = () => change(repositoryId, { ticks: Object.fromEntries(Object.entries(of(repositoryId).ticks).filter(([path, one]) => one !== own[path])) });
  change(repositoryId, { ticks: { ...of(repositoryId).ticks, ...own } });
  try {
    await link.call('stage', { repositoryId, paths: files.map(({ path }) => path), isStaged });
    setTimeout(forget, TICK_LASTS);
  } catch (error) {
    forget();
    change(repositoryId, { trouble: { problem: toProblem(error), way: null } });
  }
}

const named = (files: GitFile[]) => (files.length === 1 ? visible(nameOf(files[0]!.path)) : plural(files.length, 'file'));

/** Without a question, because it can be taken back. */
export async function discard(repositoryId: string, files: GitFile[]) {
  await act(repositoryId, 'other', async () => {
    const { undo, saved } = await link.call('discard', { repositoryId, paths: files.map(({ path }) => path) });
    showSnack(`The changes in ${named(files)} are gone.`, {
      name: `Bring back the changes in ${named(files)}`,
      run: () => void bringBack(repositoryId, undo),
    });
    return { saved };
  });
}

export async function bringBack(repositoryId: string, undo: string) {
  if (await act(repositoryId, 'other', () => link.call('bringBack', { repositoryId, undo }))) say('The changes are back');
}

export async function forgetSaved(repositoryId: string) {
  change(repositoryId, { saved: [] });
  const state = stateOf(repositoryId);
  if (state?.saved.length || state?.discarded) await act(repositoryId, 'other', async () => void (await link.call('forgetSaved', { repositoryId })));
}

/** Shows all changes of a repository, at this file. */
export function openDiff(repositoryId: string, path?: string) {
  const tab = openTab(DIFF, repositoryId);
  wanted.set({ tabId: tab.id, file: path === undefined ? null : fileKey(repositoryId, path) });
  return tab;
}

// ---- Commit ----

/** What the user wrote for the next commit, by repository. */
export const messages = sharedStore<Record<string, string>>('git-messages', {}, (saved) =>
  isRecord(saved) ? Object.fromEntries(Object.entries(saved).filter((one): one is [string, string] => typeof one[1] === 'string')) : null,
);
export const write = (repositoryId: string, text: string) => messages.set((all) => ({ ...all, [repositoryId]: text }));

/** What goes in the next commit: what is ticked, and all of it when nothing is. What clashes is never taken along unasked. */
export function nextCommit(files: GitFile[]) {
  const chosen = files.filter(isTicked);
  return chosen.length ? { files: chosen, isAll: false } : { files: files.filter(({ change }) => change !== 'conflict'), isAll: true };
}

export async function commit(repositoryId: string) {
  const state = stateOf(repositoryId);
  const message = messages.get()[repositoryId]?.trim();
  if (!message) return focusMessage(repositoryId);
  if (!state?.files.length) return;
  const { files, isAll } = nextCommit(ticked(state.files, of(repositoryId).ticks));
  const works = await act(repositoryId, 'commit', async () => {
    if (isAll) await link.call('stage', { repositoryId, paths: files.map(({ path }) => path), isStaged: true });
    await link.call('commit', { repositoryId, message });
  });
  if (!works) return;
  write(repositoryId, '');
  say('Committed');
}

export function focusMessage(repositoryId: string) {
  drawNow();
  document.querySelector<HTMLElement>(`#side [data-commit="${CSS.escape(repositoryId)}"]`)?.focus();
}

// ---- The other side ----

/** Asks what a push would do. The user says yes to exactly that. */
export const askPush = (repositoryId: string) =>
  act(
    repositoryId,
    'push',
    async () => {
      const plan = await link.call('planPush', { repositoryId });
      if (plan) change(repositoryId, { plan });
      else showSnack('There is nothing to push.');
    },
    ({ code }) => (code === 'diverged' ? 'pull' : null),
  );

export async function push(repositoryId: string, plan: PushPlan, isMeant = false) {
  change(repositoryId, { plan: null });
  const works = await act(repositoryId, 'push', async () => void (await link.call('push', { repositoryId, planId: plan.planId, isMeant })), ({ code }) => (code === 'diverged' ? 'pull' : code === 'too-late' ? 'push' : code === 'has-key' ? { push: plan } : null));
  if (works) showSnack(`Pushed to ${visible(plan.branch)}.`);
}

export async function pull(repositoryId: string, how: 'merge' | 'rebase' | null = null) {
  let leftOut: KeptCommit[] = [];
  const pulling = async () => {
    const done = await link.call('pull', { repositoryId, how });
    leftOut = done.leftOut;
    return done;
  };
  const works = await act(repositoryId, 'pull', pulling, ({ code }) => (code === 'diverged' ? 'bring-together' : null));
  if (!works) return;
  if (leftOut.length) showSnack(`Pulled. ${namesOf(leftOut)} ${leftOut.length === 1 ? 'is' : 'are'} left out, because the same change is there already.`);
  else say('Pulled');
}

export async function lookForNew(repositoryId: string) {
  if (await act(repositoryId, 'fetch', async () => void (await link.call('fetch', { repositoryId })))) say('Looked for new commits');
}

// ---- Branches ----

export const branchesOf = async (repositoryId: string) => (await link.call('branches', { repositoryId })).branches;

export async function switchTo(repositoryId: string, branch: string, isNew = false) {
  const works = await act(repositoryId, 'other', () => link.call('switchTo', { repositoryId, branch, isNew }));
  if (works) say(`Now on ${visible(branch)}`);
  return works;
}

export async function removeBranch(repositoryId: string, branch: string) {
  if (await act(repositoryId, 'other', async () => void (await link.call('removeBranch', { repositoryId, branch })))) showSnack(`${visible(branch)} is removed.`);
}

export const giveUp = (repositoryId: string) =>
  act(repositoryId, 'other', async () => {
    const { commits } = await link.call('giveUp', { repositoryId });
    if (commits.length) showSnack(`${namesOf(commits)} ${commits.length === 1 ? 'is' : 'are'} on no branch any more. Look under Settings, Kept files.`);
  });

const namesOf = (commits: KeptCommit[]) => `“${commits[0]!.title}”${commits.length > 1 ? ` and ${plural(commits.length - 1, 'more commit')}` : ''}`;

export const branchName = ({ branch, head }: Pick<GitState, 'branch' | 'head'>) => (branch !== null ? visible(branch) : head ? `No branch, at ${head.slice(0, 7)}` : 'No branch');

/** The first state of a repository, also when no list follows it. */
export const stateSoon = (repositoryId: string) =>
  new Promise<GitState | null>((done) => {
    const params = { repositoryId };
    const look = () => {
      const { value, state } = states.seen(params);
      if (!value && state?.is !== 'refused') return;
      queueMicrotask(() => stop());
      done(value);
    };
    const stop = states.subscribe(params, look);
    look();
  });
