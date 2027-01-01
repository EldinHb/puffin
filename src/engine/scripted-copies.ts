import { basename, dirname } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { ProblemError, type BranchesOf, type ChangedFile, type Chat, type ChatBranch, type FileDiff, type Kept, type OldBranches, type Params, type Problem, type Repository, type Result, type ResultItem, type Task, type Turn, type Worktree } from '../protocol/index.ts';
import type { BranchSide, Host, MergedBranch } from '../plugin-api/engine.ts';
import { pullIn } from './branch-looks.ts';
import type { BranchPlace } from './chat-branches.ts';
import { HalfDoneError, type Accepted, type BranchChanges, type BranchFile, type Copies, type Finished, type Stands } from './copies.ts';
import { alsoHas, hasOther, refusalOf, type StateOf } from './branch-refusals.ts';
import { GitError } from './git.ts';

/** What a chat changes, one more file after each turn. */
const WORK: ChangedFile[] = [
  { path: 'src/frost/warning.ts', added: 2, removed: 1, change: 'changed' },
  { path: 'src/frost/zones.ts', added: 2, removed: 0, change: 'added' },
  { path: 'src/frost/old-day.ts', added: 0, removed: 2, change: 'deleted' },
];

/** What it changes in every other repository, when the message says so. */
const OTHER_WORK: ChangedFile[] = [{ path: 'src/zones.ts', added: 3, removed: 1, change: 'changed' }];

const DIFFS: Record<string, FileDiff> = {
  'src/frost/warning.ts': {
    before: 'export function frostWarning(garden: Garden, now: Date) {\n  const today = now.toISOString().slice(0, 10);\n  return garden.lows[today] < 2;\n}\n',
    after: 'import { dayIn } from "./zones";\n\nexport function frostWarning(garden: Garden, now: Date) {\n  const today = dayIn(garden.timeZone, now);\n  return garden.lows[today] < 2;\n}\n',
    omitted: null,
  },
  'src/frost/zones.ts': { before: null, after: 'export const dayIn = (timeZone: string, now: Date) =>\n  new Intl.DateTimeFormat("sv-SE", { timeZone }).format(now);\n', omitted: null },
  'src/frost/old-day.ts': { before: 'export const today = () =>\n  new Date().toISOString();\n', after: null, omitted: null },
};

/** What has no lines to show. */
const RUNNABLE: ChangedFile = { path: 'scripts/water.sh', added: 0, removed: 0, change: 'changed', canRun: true };
/** Turned around, the end of its name reads "txt.exe". */
const HIDDEN: ChangedFile = { path: 'src/frost/notes\u202Eexe.txt', added: 0, removed: 0, change: 'added', isBinary: true };
const PICTURE: ChangedFile = { path: 'assets/tomato.png', added: 0, removed: 0, change: 'added', isBinary: true };

/** What clashes is on the list too when it is as it was on the branch. */
const withClashing = (files: ChangedFile[], clashes: string[] = []): ChangedFile[] =>
  [...files, ...clashes.filter((path) => !files.some((file) => file.path === path)).map((path) => ({ path, added: 0, removed: 0, change: 'changed' as const, isBinary: true }))];

/** Twenty thousand lines, of which one in five hundred changed. */
const LARGE: ChangedFile = { path: 'src/plants.ts', added: 40, removed: 40, change: 'changed' };
const plants = (change: string) => Array.from({ length: 20_000 }, (_, line) => `export const plant${line} = { row: ${line}, name: "${line % 500 === 250 ? change : 'Bean'}" };\n`).join('');

function linesOf(path: string): FileDiff {
  if (path === PICTURE.path || path === HIDDEN.path) return { before: null, after: null, omitted: 'binary' };
  if (path === RUNNABLE.path) return { before: 'npm run water\n', after: 'npm run water\n', omitted: null };
  if (path === LARGE.path) return { before: plants('Leek'), after: plants('Beet'), omitted: null };
  return DIFFS[path] ?? { before: null, after: 'A note.\n', omitted: null };
}

const COMMIT = 'c0ffee1c0ffee1c0ffee1c0ffee1c0ffee1c0ffe';

/** The commit message that it proposes. */
const PROPOSED = 'Warn about frost on the day of the garden\n\nThe warning used the day in Greenwich, so gardens east of it got it too late.';

const DAY = 24 * 60 * 60 * 1000;

type OldBranch = OldBranches['branches'][number];
type Side = OldBranch['here'];

const REMOTE = { name: 'origin', address: 'https://example.com/garden/greenhouse.git' };

/** What an old branch has on one side: all of it is in main, or so many commits of its own, at another commit for each name. */
const sideOf = (digit: string, own = 0, stays: string | null = null): Side => ({ commit: digit.repeat(40), isIn: own === 0, own, stays });

/** The old branches of each repository, before any is removed. */
function playedBranches(): OldBranch[] {
  const last = (title: string, days: number, by = 'Robin Vermeer') => ({ title, at: Date.now() - days * DAY, by });
  const pull = (number: number, state: 'open' | 'merged') => ({ number, url: `https://example.com/garden/greenhouse/pull/${number}`, state });
  return [
    // Its pull request is open, so it stays on the remote.
    { name: 'feature/zones', last: last('Give each bed its zone', 6), here: sideOf('1', 1), there: sideOf('1', 1, 'Pull request #52 is open, and removing the branch there would close it.'), pull: pull(52, 'open') },
    // Open in the user's folder, so it stays here.
    { name: 'wip/greenhouse', last: last('Try the greenhouse view', 12), here: sideOf('2', 3, 'It is open in your folder. Switch to another branch first.'), there: null },
    // Merged, here and on the remote.
    { name: 'fix/old-day', last: last('Use the day of the garden', 40), here: sideOf('3'), there: sideOf('3'), pull: pull(41, 'merged') },
    // Merged, and only here.
    { name: 'tidy-beds', last: last('Tidy the list of beds', 75), here: sideOf('4'), there: null },
    // Only on the remote, of somebody else.
    { name: 'sam/seed-list', last: last('Sort the seed list', 110, 'Sam de Wit'), here: null, there: sideOf('5') },
    // Two commits that main does not have.
    { name: 'try/drip-lines', last: last('Draw the drip lines', 190), here: sideOf('6', 2), there: sideOf('6', 2) },
  ];
}

/** As Git says it in `push.ts`. */
const UNREACHABLE: Problem = { code: 'github-unavailable', message: 'Git could not reach the remote. fatal: unable to access https://example.com/garden/greenhouse.git/: Could not resolve host: example.com', fix: 'Look whether you are online, and whether `git fetch` works in a terminal.' };

const keptOf = (one: Pick<Kept, 'id' | 'kind' | 'chatTitle' | 'from' | 'size'> & Partial<Kept>, days: number): Kept => {
  const keptAt = Date.now() - days * DAY;
  return { keptAt, daysLeft: 14 - days, until: keptAt + 14 * DAY, place: `/tmp/puffin-fake/kept/${one.id}/was`, files: [], fileCount: 0, commits: [], leftOut: [], ...one };
};
const KEPT: Kept[] = [
  keptOf({ id: 'one', kind: 'replaced', chatTitle: null, from: '/tmp/puffin-fake/garden', size: 24_576, files: ['src/frost/old-day.ts', 'src/frost/warning.ts'], fileCount: 2 }, 0),
  keptOf({ id: 'two', kind: 'removed-chat', chatTitle: 'Water the tomatoes', from: '/tmp/puffin-fake/copies/two/garden', size: 48_000_000, leftOut: ['node_modules/'] }, 3),
  keptOf({ id: 'four', kind: 'brought-back', chatTitle: 'Plan the beds', from: '/tmp/puffin-fake/copies/four/garden', size: 2_400, files: ['src/beds.ts'], fileCount: 1 }, 5),
  keptOf({ id: 'three', kind: 'unused-copy', chatTitle: 'Sort the seeds', from: '/tmp/puffin-fake/copies/three/garden', size: 1_900_000_000 }, 12),
  keptOf({ id: 'five', kind: 'replaced-by-git', chatTitle: null, from: '/tmp/puffin-fake/garden', size: 0, commits: [{ id: '7d1e5ed07d1e5ed0', title: 'Sort the beds' }] }, 13),
];

/** The engine tries it twice before it says so. */
const jamOf = ({ title }: Chat) => (title.toLowerCase().includes('jammed') ? 2 : 0);

type Files = Record<string, ChangedFile[]>;

interface Copy {
  /** What the user asked last. */
  text: string;
  /** By the id of the repository. */
  files: Files;
  /** How the files were after each turn, and after what the user did with the result. */
  history: { turn: number; files: Files }[];
  /** For undoing. */
  before: Files;
  /** What the last card shows. */
  shown: string;
  /** The first Accept did not work, for a chat that plays that. */
  wasRefused: boolean;
  /** Of the last work that was accepted. */
  accepted?: { turnId: string; itemId: string };
  /** An Accept that has to be finished first. */
  halfDone: { itemId: string; messages: Record<string, string>; accepted: Accepted[] } | null;
  /** How many times the files cannot be put in the copy. */
  failsToPut: number;
  /** How many times more a file still clashes when it is looked at. */
  clashesFor: number;
  /** Of a worker in a team: its task, and what went wrong with it already. */
  task: string;
  wrong: Set<string>;
  /** The message after which Puffin could not look, and whether it did since. */
  unseen: { text: string; isSeen: boolean } | null;
}

/**
 * Plays copies for the fake agent, in memory only: no file is touched and no command is run. A chat
 * gets them when the word "job" or "team" is in its first message, when it watches or works on a pull request, or when it has several repositories;
 * docs/development.md lists the other words.
 */
export class ScriptedCopies implements Copies {
  private readonly copies = new Map<string, Copy>();

  private keptNow = KEPT;
  /** The branches that Accept made, in all chats, by repository. */
  private readonly made = new Map<string, Set<string>>();
  /** The old branches that are left, by repository and by name. */
  private readonly old = new Map<string, Map<string, OldBranch>>();
  /** Branches that were removed on this computer, as `repositoryId` and name. */
  private readonly goneHere = new Set<string>();

  constructor(private readonly pace = 15) {}

  /** The fake agent tells what it was asked. */
  heard(folder: string, text: string) {
    const copy = this.copy(basename(dirname(folder)));
    copy.text = text.toLowerCase();
    if (!copy.text.includes('your task: ')) return;
    copy.task = copy.text.split('your task: ')[1]!;
    copy.wrong = new Set();
  }

  areFor(chat: Chat, repositories: Repository[]) {
    return repositories.length > 1 || /job|\bteam\b|^(watch|work on) pull request/i.test(chat.title);
  }

  /** Its folders have no git, and nothing in them changes. */
  problemOf = () => null;

  create(chat: Chat, { folder, name }: Repository): Promise<Worktree> {
    const copy = `${folder}-copies/${chat.id}/${name}`;
    return Promise.resolve({ folder: copy, top: copy, branch: `puffin/${chat.id.slice(0, 8)}`, target: 'main', uncommitted: 2, missing: ['.env', 'node_modules/'], kept: [], identity: '', isReady: false });
  }

  refill() {
    return Promise.resolve();
  }

  markSaid() {
    return Promise.resolve();
  }

  afterSetup() {
    return Promise.resolve([]);
  }

  isThere() {
    return true;
  }

  begin() {
    return Promise.resolve([]);
  }

  remove() {
    return Promise.resolve();
  }

  park() {
    return Promise.resolve();
  }

  keepBranches(chat: Chat) {
    return Promise.resolve(chat.repositories.flatMap(({ repositoryId, worktree }) => (worktree?.kept ?? []).map(({ name }) => ({ repositoryId, name, as: `${name}-2` }))));
  }

  empty() {
    return Promise.resolve();
  }

  kept() {
    return Promise.resolve(this.keptNow);
  }

  deleteKept(ids: string[]) {
    this.keptNow = this.keptNow.filter(({ id }) => !ids.includes(id));
    return Promise.resolve();
  }

  /** Nearly nothing after a chat with "low room" in its first message, until something is deleted. */
  room() {
    return [...this.copies.values()].some(({ text }) => text.includes('low room')) && this.keptNow.length === KEPT.length ? 0.9e9 : 80e9;
  }

  recover() {
    return Promise.resolve([]);
  }

  placeAt() {
    return Promise.resolve();
  }

  fetchPull() {
    return Promise.resolve('c0ffee1'.repeat(6).slice(0, 40));
  }

  hasBegun() {
    return true;
  }

  beginOn() {
    return Promise.resolve();
  }

  commitWork() {
    return Promise.resolve({ commit: 'c0ffee1'.repeat(6).slice(0, 40), asks: [] });
  }

  async run({ folder }: Worktree, command: string, __: boolean | { opened: string[] }, signal: AbortSignal) {
    await sleep(this.pace * 60, undefined, { signal });
    const hasWorked = !command.includes('fail') && !this.goesWrong(this.copy(basename(dirname(folder))), 'red tests');
    return { hasWorked, output: hasWorked ? '43 passed in 1.8 s' : '✗ uses the day of the garden\n42 passed, 1 failed' };
  }

  /** Its tests write nothing. */
  trees() {
    return Promise.resolve([]);
  }

  isBusy() {
    return false;
  }

  checkOpen = () => Promise.resolve();

  finish(chat: Chat, turn: Turn, by: 'turn' | 'engine' | 'user' = 'turn'): Promise<Finished> {
    const copy = this.copy(chat.id);
    if (copy.text.includes('unreadable') && copy.unseen?.text !== copy.text) {
      copy.unseen = { text: copy.text, isSeen: false };
      return Promise.reject(new GitError('add', 128, 'error: open("notes/secret.md"): Permission denied'));
    }
    // The work of a team comes from its workers.
    const isOfTeam = chat.lead !== undefined || chat.team?.state === 'working' || chat.team?.state === 'stopped' || copy.text.startsWith('you lead a team');
    const isNew = isOfTeam ? JSON.stringify(copy.files) !== JSON.stringify(copy.history.at(-1)?.files ?? {}) : !copy.text.includes('why');
    const isLate = copy.unseen?.isSeen === false;
    if (copy.unseen) copy.unseen.isSeen = true;
    const [first, ...others] = chat.repositories.filter(({ access }) => access === 'change').map(({ repositoryId }) => repositoryId);
    const files = { ...copy.files };
    // Only a turn makes something, or the look that comes instead of the one that failed after it.
    if (isNew && !isOfTeam && first && (by === 'turn' ? copy.history.at(-1)?.turn !== turn.number : isLate)) {
      const known = files[first] ?? [];
      const next = copy.text.includes('large') ? LARGE : copy.text.includes('program') ? RUNNABLE : copy.text.includes('picture') ? PICTURE : copy.text.includes('hidden name') ? HIDDEN : WORK[known.length];
      files[first] = [...known, next ?? { path: `notes/${turn.number}.md`, added: 1, removed: 0, change: 'added' }];
    }
    if (by === 'turn' && isNew && !isOfTeam && copy.text.includes('both')) for (const id of others) files[id] = OTHER_WORK;
    if (by === 'turn' && copy.text.includes('take the rest back')) for (const id of Object.keys(files)) files[id] = [];
    this.set(copy, turn.number, files);
    const changed = chat.repositories.filter(({ repositoryId, access }) => access === 'change' && files[repositoryId]?.length);
    const gaps: Finished['repositories'][number]['gaps'] = copy.text.includes('submodule') ? ['submodules'] : [];
    const clashes = copy.clashesFor > 0 ? { clashes: [chat.title.includes('photo') ? 'assets/leek.png' : 'src/frost/warning.ts'] } : {};
    const isSame = copy.shown === JSON.stringify([files, clashes]);
    copy.shown = JSON.stringify([files, clashes]);
    if (by !== 'engine') copy.clashesFor = Math.max(0, copy.clashesFor - 1);
    // Commits on a branch that is not in the result.
    const here = first !== undefined && copy.text.includes('other branch') ? [first] : [];
    const kept = here.map((repositoryId) => ({ repositoryId, kept: [{ name: 'feature', ref: `refs/puffin/kept/${chat.id.slice(0, 8)}/heads/feature` }] }));
    return Promise.resolve({ repositories: changed.map(({ repositoryId }) => ({ repositoryId, files: withClashing(files[repositoryId]!, repositoryId === first ? clashes.clashes : []), gaps, ...(repositoryId === first && clashes), skippedHooks: copy.text.includes('hook') ? ['pre-commit'] : [], ...(copy.text.includes('lock file') && { notes: ['Left out, because only the setup changed it: package-lock.json.'] }), message: copy.text.includes('unnamed') ? null : repositoryId !== first && copy.text.includes('own message') ? 'Give each garden its time zone' : PROPOSED })), isNew: by === 'turn' ? isNew : !isSame, leftOut: first && copy.text.includes('leave out') ? [{ repositoryId: first, paths: ['notes/'] }] : [], branches: here.map((repositoryId) => ({ repositoryId, names: ['feature'] })), kept });
  }

  diff(_: Chat, __: ResultItem, ___: string, path: string): Promise<FileDiff> {
    return Promise.resolve(linesOf(path));
  }

  knownNames({ repositories }: ResultItem) {
    return Promise.resolve(repositories.map(({ repositoryId }) => ({ taken: ['main', 'feature', 'fix/frost', ...(this.made.get(repositoryId) ?? [])], main: ['main'] })));
  }

  /** "merged pull", "closed pull", "merged locally" (without a pull request), "by hand" (somebody opened one on GitHub), "remote moved", "branch gone", "diverged" and "to push" in the title play that of a branch that the chat made, and "no connection" that no remote answers. */
  branches(chat: Chat, looks: boolean): Promise<BranchesOf[]> {
    const at = chat.updatedAt;
    const plain = { isOfChat: false, isOpen: false, isOnRemote: false, base: null, last: { title: 'Start the garden planner', at: chat.createdAt }, isDefault: false, isShared: false, state: 'here' as const };
    return Promise.resolve(chat.repositories.flatMap(({ repositoryId, worktree, branches = [] }) => {
      if (!worktree) return [];
      const made = branches.toReversed().map((one) => {
        const now = this.goneHere.has(`${repositoryId} ${one.name}`) ? { state: 'gone' as const } : this.stateIn(chat, one, looks);
        return { ...plain, name: one.name, isOfChat: true, isOnRemote: 'pull' in now, base: one.base, last: one.last ?? { title: chat.title, at }, ...now };
      });
      const all = [...made, { ...plain, name: 'main', isOpen: true, isOnRemote: true, isDefault: true, isShared: true }];
      const { target } = worktree;
      return [{ repositoryId, hasRemote: true, target, branches: all.sort((a, b) => Number(b.name === target) - Number(a.name === target)), problem: looks && chat.title.toLowerCase().includes('no connection') ? { code: 'github-unavailable', message: 'GitHub did not answer in time.', fix: null } : null }];
    }));
  }

  private stateIn(chat: Chat, one: ChatBranch, looks = true): StateOf {
    const now = stateIn(chat, one, looks, this.copy(chat.id).accepted, this.opened.has(chat.id));
    if (now.toPush && this.apart.has(chat.id)) return { state: chat.title.toLowerCase().includes('remote moved') ? this.caughtUp.has(chat.id) ? 'here' : 'behind' : 'diverged', ...(now.pull && { pull: now.pull }) };
    return this.caughtUp.has(chat.id) && now.state === 'behind' ? { ...now, state: 'here' } : now;
  }

  /** Also for a merged one. "branch gone" in the title plays that Puffin cannot show it, "picture" and "large" files without lines and with many, and "hidden name" one with a character that turns its name around. */
  branchChanges(chat: Chat, repositoryId: string, branch: string): Promise<BranchChanges> {
    const at = chat.repositories.findIndex((one) => one.repositoryId === repositoryId);
    const made = chat.repositories[at]?.branches?.find(({ name }) => name === branch);
    if (!made) return Promise.reject(new ProblemError('not-found', `${branch} is not a branch of this chat.`));
    const title = chat.title.toLowerCase();
    if (title.includes('branch gone')) return Promise.reject(new ProblemError('not-found', `Puffin cannot show what ${branch} changes. The branch is not there any more.`));
    const files = at ? OTHER_WORK : [...WORK, ...(title.includes('picture') ? [PICTURE] : []), ...(title.includes('hidden name') ? [HIDDEN] : []), ...(title.includes('large') ? [LARGE] : [])];
    return Promise.resolve({ base: made.base ?? 'main', commit: COMMIT, files });
  }

  async branchDiff(chat: Chat, { repositoryId, branch, path }: BranchFile): Promise<FileDiff> {
    const { files } = await this.branchChanges(chat, repositoryId, branch);
    if (!files.some((file) => file.path === path)) throw new ProblemError('not-found', `${path} is not in the changes of ${branch}.`);
    return linesOf(path);
  }

  /**
   * The same branches in each repository, and those that an Accept made there. What is removed is gone at the next load. These words in the last message of any chat play what goes wrong:
   * "removal refused" that the remote does not let a branch go, and "remote away" that the remote cannot be reached.
   */
  async oldBranches(repositoryId: string): Promise<OldBranches> {
    await sleep(this.pace * 20);
    const isAway = this.said('remote away');
    const branches = [...this.oldIn(repositoryId).values()].sort((a, b) => b.last.at - a.last.at).map((one) => (isAway && one.there ? { ...one, there: { ...one.there, stays: one.there.stays ?? 'Puffin could not reach origin, so it stays there.' } } : { ...one }));
    return { repositoryId, trunk: 'main', remote: REMOTE, branches, more: 0, problem: isAway ? UNREACHABLE : null };
  }

  /** There are no folders here, so a side goes when asked, and stays until then. */
  mergedBranch(_repositoryId: string, { remove }: MergedBranch): ReturnType<Host['mergedBranch']> {
    const side = (where: 'here' | 'there'): BranchSide => (remove.includes(where) ? { is: 'removed', why: null, canRemove: false } : { is: 'stays', why: null, canRemove: true });
    return Promise.resolve({ here: side('here'), there: side('there') });
  }

  async removeBranches({ repositoryId, address, branches }: Params<'removeBranches'>): Promise<Result<'removeBranches'>> {
    await sleep(this.pace * 20);
    const left = this.oldIn(repositoryId);
    return { branches: branches.map(({ name, ...asked }) => {
      const known = left.get(name);
      const kept = new Set<string>();
      let problem: Problem | null = null;
      const remove = (side: 'here' | 'there'): 'removed' | 'stays' | null => {
        const seen = asked[side];
        if (!seen) return null;
        const now = known?.[side];
        const refusal: Problem | null = !known || !now ? { code: 'not-found', message: `${name} is not ${side === 'here' ? 'on this computer' : 'on origin'} any more. Nothing was removed there.`, fix: null }
          : now.commit !== seen.commit || now.isIn !== seen.isIn ? { code: 'outdated', message: `${name} changed since you looked. Nothing was removed there.`, fix: 'Look at the list again.' }
          : side === 'there' && address !== REMOTE.address ? { code: 'outdated', message: `origin has another address than you saw. ${name} stays there.`, fix: 'Look at the list again.' }
          : now.stays ? { code: 'invalid', message: now.stays, fix: null }
          : side === 'there' && this.said('remote away') ? UNREACHABLE
          : side === 'there' && this.said('removal refused') ? { code: 'command-failed', message: `origin did not remove ${name}: protected branch hook declined.`, fix: 'Remove it on the website of the remote, or ask who can.' }
          : null;
        if (refusal) {
          problem ??= refusal;
          return 'stays';
        }
        if (!now!.isIn) kept.add(`refs/puffin/removed/${name}`);
        known![side] = null;
        if (side === 'here') this.goneHere.add(`${repositoryId} ${name}`);
        return 'removed';
      };
      const done = { name, here: remove('here'), there: remove('there'), kept: [...kept], problem };
      if (known && !known.here && !known.there) {
        left.delete(name);
        this.made.get(repositoryId)?.delete(name);
      }
      return done;
    }) };
  }

  private oldIn(repositoryId: string) {
    let left = this.old.get(repositoryId);
    if (!left) this.old.set(repositoryId, (left = new Map(playedBranches().map((one) => [one.name, one]))));
    return left;
  }

  /** Whether the last message of some chat has these words. */
  private said(words: string) {
    return [...this.copies.values()].some(({ text }) => text.includes(words));
  }

  /** Somebody else pushed to the pull request of this chat, or opened it, which it heard when its own push or pull request was refused. */
  didOthers(chatId: string, did: 'pushed' | 'opened') {
    (did === 'pushed' ? this.apart : this.opened).add(chatId);
  }

  private readonly opened = new Set<string>();
  private readonly apart = new Set<string>();
  private readonly caughtUp = new Set<string>();

  getNewer(chat: Chat, _: string, branch: string): Promise<number> {
    if (chat.title.toLowerCase().includes('diverged')) return Promise.reject(hasOther(branch));
    this.caughtUp.add(chat.id);
    return Promise.resolve(2);
  }

  /** "builds on" in the title plays that the work cannot be without the branch that it is on, and "offline" that the remote could not be reached. */
  async stand(chat: Chat, places: BranchPlace[], decide: (to: Stands[]) => void): Promise<string[]> {
    const from = (id: string) => chat.repositories.find(({ repositoryId }) => repositoryId === id)?.worktree?.target ?? 'main';
    const to = places.map(({ repositoryId, branch }) => ({ repositoryId, branch: branch ?? 'main', asKnown: chat.title.toLowerCase().includes('offline') })).filter(({ repositoryId, branch }) => branch !== from(repositoryId));
    const title = chat.title.toLowerCase();
    const needs = title.includes('builds on') ? [...new Set(to.map(({ repositoryId }) => from(repositoryId)))] : [];
    if (to.length && !needs.length) decide(to);
    if (title.includes('slow branch')) await sleep(1500);
    return needs;
  }

  accept(chat: Chat, result: ResultItem, newBranch?: string, buildsOn?: string[]) {
    const copy = this.copy(chat.id);
    const title = chat.title.toLowerCase();
    const isFirst = !copy.wasRefused;
    if (isFirst && title.includes('clash')) {
      return Promise.reject(new ProblemError('conflict', 'Newer commits on main change the same lines: src/frost/warning.ts.', 'Let the agent solve it, then accept the new result.'));
    }
    if (isFirst && title.includes('rewritten')) {
      return Promise.reject(new ProblemError('outdated', 'main was rewritten since this work began, for example by an amend, a rebase or a reset. Nothing was changed.', 'Let Puffin put this work on the branch as it is now. Then look at the result again.'));
    }
    copy.wasRefused = true;
    if (isFirst && title.includes('unplugged')) {
      return Promise.reject(new ProblemError('folder-missing', `The repository is not at /Volumes/Garden/${basename(chat.repositories[0]!.worktree!.folder)} now, or another one is there. Nothing was changed.`, 'Put it back, then accept again.'));
    }
    // In the words of worktrees.ts and take.ts.
    if (isFirst && title.includes('detached')) {
      return Promise.reject(new ProblemError('cannot-accept', 'Your folder is on no branch, so Puffin does not know where this belongs. Nothing was changed.', 'Go to a branch, for example with `git switch main`, then accept again.'));
    }
    if (isFirst && title.includes('full disk')) {
      return Promise.reject(new ProblemError('cannot-accept', 'The disk is full. Nothing was changed.', 'Make some room, then accept again.'));
    }
    if (isFirst && title.includes('no room')) {
      return Promise.reject(new ProblemError('disk-full', 'The disk is full.', 'Make some room, then try again.')); // Found out before Accept looked at anything.
    }
    if (isFirst && title.includes('locked')) {
      return Promise.reject(new ProblemError('cannot-accept', 'Puffin cannot replace src/frost/warning.ts in /tmp/puffin-fake/garden, because the file or its folder is locked or read-only. Nothing was changed.', 'Unlock it, then accept again.'));
    }
    if (isFirst && title.includes('editing')) {
      return Promise.reject(new ProblemError('cannot-accept', 'You are changing src/frost/warning.ts yourself. Nothing was changed.', 'Commit or undo your change in that file, then accept again.'));
    }
    const targetOf = (id: string) => chat.repositories.find(({ repositoryId }) => repositoryId === id)?.worktree?.target ?? 'main';
    for (const { repositoryId, accepted: isIn } of result.repositories) {
      if (isIn) continue; // The rest goes after it.
      const target = targetOf(repositoryId);
      const made = chat.repositories.find((one) => one.repositoryId === repositoryId)?.branches?.find(({ name }) => name === target);
      if (!made) continue;
      const refusal = refusalOf(target, this.stateIn(chat, made), newBranch) ?? (newBranch && !buildsOn?.includes(target) ? alsoHas(newBranch, target) : null);
      if (refusal) return Promise.reject(refusal);
    }
    for (const { repositoryId } of newBranch ? result.repositories : []) {
      this.made.set(repositoryId, (this.made.get(repositoryId) ?? new Set()).add(newBranch!));
      this.goneHere.delete(`${repositoryId} ${newBranch}`);
      // Only on this computer, with a commit that main does not have.
      this.oldIn(repositoryId).set(newBranch!, { name: newBranch!, last: { title: result.repositories.find((one) => one.repositoryId === repositoryId)!.message.split('\n')[0]!, at: Date.now(), by: 'Robin Vermeer' }, here: { commit: COMMIT, isIn: false, own: 1, stays: null }, there: null });
    }
    const accepted: Accepted[] = result.repositories.map(({ repositoryId }) => ({ repositoryId, commit: COMMIT, base: targetOf(repositoryId), branch: newBranch ?? targetOf(repositoryId), isNewBranch: !!newBranch, newer: title.includes('newer') ? 3 : 0, isElsewhere: title.includes('elsewhere'), saved: title.includes('saving') ? [{ path: 'src/frost/warning.ts', place: '/tmp/puffin-fake/kept/now/was/old/src/frost/warning.ts' }] : [] }));
    const messages = Object.fromEntries(result.repositories.map(({ repositoryId, message }) => [repositoryId, message]));
    const other = Object.entries(copy.halfDone?.messages ?? {}).find(([id, message]) => messages[id] !== message);
    if (other) {
      return Promise.reject(new HalfDoneError('cannot-accept', 'An earlier Accept is half done, and its commit has the message that you gave then. So this one did not begin.', `Accept again with that message: “${other[1]}”`));
    }
    if (isFirst && title.includes('unfinished')) {
      copy.halfDone = { itemId: result.id, messages, accepted };
      return Promise.reject(new ProblemError('cannot-accept', 'Your folder went away while Puffin accepted this, so it is half done.', 'Connect the disk that it is on, then accept again.'));
    }
    if (isFirst && title.includes('torn')) {
      copy.halfDone = { itemId: result.id, messages, accepted };
      return Promise.resolve({ accepted: [], problem: { code: 'cannot-accept' as const, message: 'Accept was broken off, because src/zones.ts changed since then.', fix: 'Commit or undo your change in src/zones.ts, then accept again.' } });
    }
    if (isFirst && title.includes('halfway') && accepted.length > 1) {
      // As with real git, what is in is no longer among the changes of the copy.
      const rest = Object.entries(copy.history.at(-1)?.files ?? {}).filter(([id]) => id !== accepted[0]!.repositoryId);
      this.set(copy, copy.history.at(-1)?.turn ?? 1, Object.fromEntries(rest));
      return Promise.resolve({ accepted: accepted.slice(0, 1), problem: { code: 'cannot-accept' as const, message: `Puffin was cut off, and src/zones.ts changed since then. Only ${basename(chat.repositories[0]!.worktree!.folder)} has the work.`, fix: 'Commit or undo your change in that file, then accept the rest.' } });
    }
    copy.halfDone = null;
    copy.accepted = { turnId: result.turnId, itemId: result.id };
    this.set(copy, copy.history.at(-1)?.turn ?? 1, {});
    return Promise.resolve({ accepted, problem: null });
  }

  beforeTests() {
    return Promise.resolve();
  }

  withoutTask() {
    return Promise.resolve();
  }

  finishJoins() {
    return Promise.resolve();
  }

  startTask() {
    return Promise.resolve([]);
  }

  async bringUp(worker: Chat, lead: Chat): ReturnType<Copies['bringUp']> {
    await sleep(this.pace * 30);
    const copy = this.copy(worker.id);
    const title = copy.task.split('\n')[0]!;
    const { repositoryId } = lead.repositories.find(({ access }) => access === 'change')!;
    const path = `src/${title.replaceAll(/\W+/g, '-')}.ts`;
    const changes: Task['changes'] = [{ repositoryId, files: [{ path, added: 12, removed: 0, change: 'added' }] }];
    copy.files = { [repositoryId]: changes[0]!.files };
    return { clashes: this.goesWrong(copy, 'overlap') ? [path] : [], ofDropped: [], changes };
  }

  takeIn(lead: Chat, worker: Chat) {
    const { files } = this.copy(lead.id);
    const next = { ...files };
    for (const [id, theirs] of Object.entries(this.copy(worker.id).files)) next[id] = [...(files[id] ?? []).filter(({ path }) => !theirs.some((one) => one.path === path)), ...theirs];
    this.copy(lead.id).files = next;
    return Promise.resolve({ isTaken: true, changed: [] });
  }

  taskDiff(_: Chat, { title }: Task): Promise<FileDiff> {
    return Promise.resolve({ before: null, after: `// ${title}\nexport const linkTo = (garden: Garden) => new URL(garden.id, "https://garden.example");\n`, omitted: null });
  }

  /** Once for a task that plays it. */
  private goesWrong({ task, wrong }: Copy, word: string) {
    if (!task.includes(`play: ${word}`) || wrong.has(word)) return false;
    wrong.add(word);
    return true;
  }

  lateSaves() {
    return Promise.resolve();
  }

  checkFinished({ id }: Chat) {
    // In the words of worktrees.ts.
    return this.copy(id).halfDone ? Promise.reject(new ProblemError('cannot-accept', 'An Accept of this is not finished yet, so a part of it can be in your folder. Nothing was changed.', 'Accept it again. That finishes it.')) : Promise.resolve();
  }

  finishAccepts({ id }: Chat) {
    const copy = this.copy(id);
    const { halfDone } = copy;
    if (!halfDone) return Promise.resolve([]);
    copy.halfDone = null;
    this.set(copy, copy.history.at(-1)?.turn ?? 1, {});
    return Promise.resolve([{ chatId: id, itemId: halfDone.itemId, accepted: halfDone.accepted, problem: null }]);
  }

  finishPut({ id }: Chat) {
    const copy = this.copy(id);
    if (!copy.failsToPut) return Promise.resolve([]);
    copy.failsToPut -= 1;
    return Promise.reject(new GitError('read-tree', 128, 'fatal: something holds the files'));
  }

  update(chat: Chat, decide: () => void) {
    const copy = this.copy(chat.id);
    const title = chat.title.toLowerCase();
    copy.clashesFor = copy.wasRefused || !title.includes('unsolved') ? 0 : title.includes('stubborn') ? 2 : 1;
    copy.wasRefused = true;
    decide();
    if (!title.includes('rewritten')) return Promise.resolve([{ path: 'src/frost/warning.ts', hasMarkers: true }]);
    // The rewritten branch has a part of it already.
    copy.files = Object.fromEntries(Object.entries(copy.files).map(([id, files]) => [id, files.map((file) => (file.path === WORK[0]!.path ? { ...file, added: 1 } : file))]));
    return Promise.resolve([]);
  }

  throwAway(chat: Chat, _: ResultItem, decide: (isWhole: boolean) => void) {
    const copy = this.copy(chat.id);
    copy.before = copy.files;
    this.set(copy, copy.history.at(-1)?.turn ?? 1, {});
    copy.failsToPut = jamOf(chat);
    decide(false);
    return Promise.resolve();
  }

  bringBack(chat: Chat, result: ResultItem, decide: () => void) {
    const copy = this.copy(chat.id);
    this.set(copy, copy.history.at(-1)?.turn ?? 1, Object.fromEntries(result.repositories.map(({ repositoryId, files }) => [repositoryId, files])));
    copy.shown = JSON.stringify([copy.files, {}]);
    decide();
    return Promise.resolve(this.changedByHand(chat));
  }

  rewind(chat: Chat, turn: Turn, _: number, decide: () => void) {
    const copy = this.copy(chat.id);
    copy.before = copy.files;
    copy.files = copy.history.findLast((one) => one.turn < turn.number)?.files ?? {};
    copy.shown = JSON.stringify([copy.files, {}]);
    copy.failsToPut = jamOf(chat);
    decide();
    return Promise.resolve();
  }

  undoRewind(chat: Chat, decide: () => void) {
    const copy = this.copy(chat.id);
    copy.files = copy.before;
    copy.shown = JSON.stringify([copy.files, {}]);
    decide();
    return Promise.resolve(this.changedByHand(chat));
  }

  /** What the user changed in the copy, which a way back replaces. */
  private changedByHand({ title }: Chat) {
    return title.toLowerCase().includes('by hand') ? [{ path: 'src/frost/warning.ts', place: '/tmp/puffin-fake/kept/now/was/src/frost/warning.ts' }] : [];
  }

  private set(copy: Copy, turn: number, files: Files) {
    copy.files = files;
    copy.history.push({ turn, files });
  }

  private copy(chatId: string): Copy {
    let copy = this.copies.get(chatId);
    if (!copy) this.copies.set(chatId, (copy = { text: '', files: {}, history: [], before: {}, shown: '', wasRefused: false, halfDone: null, failsToPut: 0, clashesFor: 0, unseen: null, task: '', wrong: new Set() }));
    return copy;
  }
}

/** How a branch that the chat made is now, by the words in its title. */
function stateIn({ title }: Chat, { pull }: ChatBranch, looks: boolean, result: Copy['accepted'], isOpened: boolean): StateOf {
  const has = (words: string) => title.toLowerCase().includes(words);
  const state = has('merged pull') ? 'merged' : has('closed pull') ? 'closed' : 'open';
  const others = { number: 50, url: 'https://example.com/garden/greenhouse/pull/50' };
  const known = pull ?? (isOpened || has('by hand') ? others : undefined);
  const now = known && (looks || !pull ? { number: known.number, url: known.url, state, seenAt: Date.now() } as const : pullIn(pull));
  if (!now && has('merged locally')) return { state: 'here', isMerged: true };
  if (now?.state === 'open' && has('by hand')) return { state: 'ahead', pull: now, toPush: { commit: COMMIT, count: 1, subjects: [title] } };
  if (now?.state === 'open' && has('to push of others')) return { state: 'ahead', pull: now, toPush: { commit: 'b0bafe7'.repeat(6).slice(0, 40), count: 2, subjects: ['Water before nine', 'Name the beds'] } };
  if (now?.state === 'open' && has('to push')) return { state: 'ahead', pull: now, toPush: { commit: COMMIT, count: 1, subjects: [title], ...(result && { result }) } };
  return { state: has('branch gone') ? 'gone' : has('diverged') ? 'diverged' : has('remote moved') ? 'behind' : 'here', ...(now && { pull: now }) };
}
