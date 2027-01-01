import { theComputer } from '../../lib/here.ts';
import type { AnyPull, AutoMerge, EndedPull, MergeStop, Side, WaitsFor, Way } from '../../../plugins/git/contract.ts';
import { visible } from '../../../protocol/index.ts';
import type { IconName } from '../../icons/icons.ts';
import { listed, plural } from '../../lib/text.ts';

// What the card of a pull request says: docs/pull-card.md. No React here, so that a quick test can prove it.

/** The rows of the table of states, by the letter that the design gives them. */
export type Row = 'merged' | 'closed' | 'merging' | 'unsure' | 'asking' | 'agent' | 'question' | 'draft' | 'clash' | 'changes' | 'check' | 'comments' | 'queue' | 'behind' | 'running' | 'approval' | 'no-check' | 'needs-queue' | 'no-right' | 'rules' | 'unknown' | 'goes' | 'ready' | 'not-all';

export type ButtonKey = 'merge' | 'anyway' | 'auto' | 'ready' | 'solve' | 'update' | 'look' | 'checks' | 'github' | 'question' | 'agent' | 'push' | 'result' | 'branch';

export type IconLook = 'good' | 'bad' | 'working' | '';

export interface Head {
  row: Row;
  icon: IconName;
  look: IconLook;
  title: string;
  /** The last button, at the right. Only "merge" is filled. */
  main: ButtonKey | null;
  others: ButtonKey[];
}

/** Work that would stay behind when the user merges now. */
export interface Behind {
  /** Accepted commits that are not pushed. */
  toPush: number;
  /** A result of the chat is not accepted. */
  isResult: boolean;
  /** Its branch has other commits here than on GitHub. */
  isApart: boolean;
}
export const NOTHING_BEHIND: Behind = { toPush: 0, isResult: false, isApart: false };

/** Of the branch of one in its chat, and whether a result there waits. */
export const behindOf = (branch: { state: string; toPush?: { count: number } | undefined } | undefined, hasResult: boolean): Behind => ({ toPush: branch?.toPush?.count ?? 0, isResult: hasResult, isApart: branch?.state === 'diverged' || branch?.state === 'behind' });

/** After a click on Merge: GitHub did not say whether it took it. */
export const isUnsureOf = (problem: { message: string } | null | undefined) => problem?.message.startsWith('GitHub did not say whether') === true;

export interface Now {
  /** Undefined until the list of all has it, and once it is merged or closed. */
  pull: AnyPull | undefined;
  ended: EndedPull | undefined;
  number: number;
  /** When the pull requests of the chat are of more than one repository. */
  of: string | null;
  isMerging: boolean;
  /** GitHub did not say whether it took the merge. */
  isUnsure: boolean;
  isPaused: boolean;
  behind: Behind;
  /** Something is wrong with GitHub, and nothing was ever known. */
  isLost: boolean;
}

/** Whether only Puffin would wait: then the user can merge. */
export const canMergeNow = (pull: AnyPull) => pull.merge !== undefined && pull.merge.stops.every(({ isForUser }) => isForUser);

/** Where the plugin cannot merge at all, so neither button that would is there. */
const NO_AUTO = new Set(['draft', 'clash', 'needs-queue', 'no-right', 'no-way', 'unknown', 'in-queue']);
export const canTurnOnAuto = (pull: AnyPull) => pull.autoMerge !== undefined && !pull.autoMerge.isOn && pull.autoMerge.not === null && !NO_AUTO.has(pull.standing?.not ?? '');

const changesStop = (pull: AnyPull) => pull.merge?.stops.find(({ rule, waits }) => rule === 'approval' && !waits);

export function asksChanges(pull: AnyPull): string[] | null {
  const about = changesStop(pull)?.about;
  if (pull.status.is === 'changes-asked' && pull.status.who.length) return pull.status.who;
  if (pull.review !== 'changes-asked' && !changesStop(pull)) return null;
  return about ? [about] : [];
}

const openComments = (pull: AnyPull) => plural(pull.openComments, 'open comment');
const wordsWithApproval = (pull: AnyPull) => pull.merge?.stops.find(({ rule, about }) => rule === 'comments' && about !== null)?.about ?? null;

/** Who approved exactly this commit, and counts. */
export const approvers = (pull: AnyPull) => pull.standing?.approvedBy ?? pull.merge?.approvedBy ?? [];

/** More than three people are said short. */
export const people = (who: string[]) => (who.length > 3 ? `${who[0]}, ${who[1]} and ${who.length - 2} others` : listed(who));

/** A run in which every check was skipped says nothing, also where GitHub calls it passed. */
export const checksOf = ({ checks, hasRun }: Pick<AnyPull, 'checks' | 'hasRun'>) => (checks === 'passed' && hasRun === false ? 'none' : checks);

function rowOf({ pull, ended, isMerging, isUnsure, isPaused, behind }: Now): Row {
  if (ended) return ended.state;
  if (!pull) return 'asking';
  if (pull.status.is === 'merged') return 'merged';
  if (pull.status.is === 'closed') return 'closed';
  if (isMerging) return 'merging';
  if (isUnsure) return 'unsure';
  const { status, standing, autoMerge, chat } = pull;
  const not = standing?.not ?? null;
  if (['works', 'reviews', 'sends', 'turn', 'agent-limit'].includes(status.is)) return 'agent';
  if (['ready', 'left', 'stopped'].includes(status.is) && chat?.itemId) return 'question';
  if (not === 'draft' || (not === null && pull.isDraft)) return 'draft';
  if (not === 'clash') return 'clash';
  if (asksChanges(pull)) return 'changes';
  if (pull.checks === 'failed') return 'check';
  if (pull.openComments > 0 || pull.merge?.stops.some(({ rule }) => rule === 'comments')) return 'comments';
  if (not === 'in-queue') return 'queue';
  if (not === 'behind') return 'behind';
  if (pull.checks === 'running') return 'running';
  if (!approvers(pull).length || pull.merge?.stops.some(({ rule }) => rule === 'target')) return 'approval';
  if (checksOf(pull) === 'none') return 'no-check';
  if (not === 'needs-queue') return 'needs-queue';
  if (not === 'no-right') return 'no-right';
  if (not === 'rules' || not === 'no-way') return 'rules';
  if (!canMergeNow(pull)) return pull.merge && not === null ? 'rules' : 'unknown';
  const isOnByPuffin = autoMerge?.isOn === true && autoMerge.by === 'puffin' && !isPaused;
  const isHeld = pull.merge!.stops.length > 0;
  if (behind.toPush || behind.isResult || behind.isApart) return 'not-all';
  return isOnByPuffin && !isHeld ? 'goes' : 'ready';
}

/** The words after "Pull request {n}" for those that wait, also in the message that the work is not done. */
function waitsIn(row: Row, pull: AnyPull | undefined, base: string): string {
  switch (row) {
    case 'asking': return 'asking GitHub how it is';
    case 'agent': return 'an agent is at work';
    case 'question': return 'the agent waits for you';
    case 'draft': return 'a draft';
    case 'clash': return `clashes with ${base}`;
    case 'changes': {
      const who = pull ? asksChanges(pull) : null;
      return who?.length ? `${people(who)} ${who.length > 1 ? 'ask' : 'asks'} for changes` : 'somebody asks for changes';
    }
    case 'check': return 'a check failed';
    case 'comments': return pull && pull.openComments ? openComments(pull) : 'a comment to look at';
    case 'queue': return 'in the merge queue';
    case 'behind': return `needs the newest commits of ${base}`;
    case 'running': return 'checks run now';
    case 'approval': return 'waits for approval';
    case 'no-check': return 'no check ran';
    case 'needs-queue': return 'goes in through the merge queue';
    case 'no-right': return 'ready, and somebody else has to merge it';
    case 'rules': return 'a rule of the repository holds it up';
    case 'unknown': return 'GitHub is still looking whether it can go in';
    case 'goes': return 'ready and goes in now';
    case 'ready': return 'ready to merge';
    case 'not-all': return 'ready, but not all of your work is in it';
    default: return '';
  }
}

const ICONS: Record<Row, [IconName, IconLook]> = {
  merged: ['check_circle', 'good'], closed: ['close', ''], merging: ['sync', 'working'], unsure: ['sync', ''], asking: ['sync', ''], agent: ['schedule', 'working'], question: ['front_hand', ''], draft: ['edit', ''],
  clash: ['error', 'bad'], changes: ['forum', ''], check: ['error', 'bad'], comments: ['forum', ''], queue: ['schedule', ''], behind: ['arrow_downward', ''], running: ['schedule', ''], approval: ['schedule', ''], 'no-check': ['schedule', ''],
  'needs-queue': ['rule', ''], 'no-right': ['rule', ''], rules: ['rule', ''], unknown: ['sync', ''], goes: ['sync', 'working'], ready: ['merge', ''], 'not-all': ['difference', ''],
};

/** The buttons of a row, before what is not allowed is taken out. */
const BUTTONS: Partial<Record<Row, [ButtonKey | null, ...ButtonKey[]]>> = {
  agent: [null, 'agent'], question: ['question', 'anyway'], draft: ['ready'], clash: ['solve'], changes: ['look', 'anyway', 'auto'], check: ['checks', 'anyway', 'auto'], comments: ['look', 'anyway', 'auto'],
  queue: [null, 'github'], behind: ['update', 'auto'], running: ['auto', 'anyway'], approval: ['auto', 'anyway'], 'no-check': ['anyway', 'auto'], 'needs-queue': ['github'], 'no-right': [null, 'github'], rules: ['github', 'auto'], ready: ['merge'],
};

export function headOf(now: Now): Head {
  const { pull, ended, number, of, isLost, behind } = now;
  const row = rowOf(now);
  const name = `Pull request ${number}${of ? ` of ${of}` : ''}`;
  if (row === 'asking' && isLost) return { row, icon: 'cloud_off', look: '', title: name, main: null, others: [] };
  const base = visible(ended?.base || pull?.base || 'the default branch');
  const is = {
    merged: ' is merged', closed: ' was closed without a merge', merging: '', unsure: ': not known whether it is merged', draft: ' is a draft', clash: ` clashes with ${base}`, queue: ' is in the merge queue',
    behind: ` needs the newest commits of ${base}`, 'needs-queue': ' goes in through the merge queue', 'no-right': ' is ready, and somebody else has to merge it', goes: ' is ready and goes in now',
  } as Partial<Record<Row, string>>;
  const title =
    row === 'merging' ? `Merging pull request ${number}${of ? ` of ${of}` : ''}…`
      : is[row] !== undefined ? `${name}${is[row]}`
        : row === 'comments' && pull?.openComments ? `${name} has ${openComments(pull)}`
          : `${name}: ${waitsIn(row, pull, base)}`;
  let [main, ...others] = BUTTONS[row] ?? [null];
  if (row === 'not-all') [main, others] = [behind.toPush ? 'push' : behind.isResult ? 'result' : 'branch', ['anyway']];
  // Whatever else only Puffin would wait for: then the user can still merge, and that is not the ready way.
  if (row === 'ready' && pull?.merge?.stops.length) [main, others] = ['anyway', []];
  if (pull) {
    const allows = (key: ButtonKey | null) => {
      if (key === 'anyway') return canMergeNow(pull) && (pull.merge!.stops.length > 0 || row === 'not-all');
      if (key === 'auto') return canTurnOnAuto(pull);
      if (key === 'agent') return Boolean(pull.workId);
      return key !== null;
    };
    others = others.filter(allows);
    if (main && !allows(main)) main = null;
  }
  // Where nothing is left to say but that the user can merge it all the same, that is the button.
  if (!main && row === 'no-check' && others[0] === 'auto') [main, others] = ['auto', []];
  return { row, icon: ICONS[row][0], look: ICONS[row][1], title, main, others };
}

/** A change between two of these is not said, or a screen reader would talk all day. */
export const isQuiet = (row: Row) => ['running', 'approval', 'no-check', 'unknown'].includes(row);

// ---- The four facts ----

export type Is = 'done' | 'waiting' | 'way';
export type Link = 'look' | 'checks' | 'github' | 'answer';
export interface Fact {
  is: Is;
  words: string;
  link?: Link;
}

function approvalFact(pull: AnyPull, base: string): Fact {
  const asked = asksChanges(pull);
  if (asked) return { is: 'way', words: asked.length ? `${people(asked)} ${asked.length > 1 ? 'ask' : 'asks'} for changes` : 'Somebody asks for changes', link: 'look' };
  if (pull.merge?.stops.some(({ rule, waits, why }) => rule === 'approval' && !waits && why.includes('more reviews'))) return { is: 'way', words: 'It has more reviews than Puffin can read', link: 'github' };
  const yes = approvers(pull);
  if (pull.merge?.stops.some(({ rule }) => rule === 'target') && pull.merge.approvedBy.length === 0) return { is: 'waiting', words: `${people(pull.standing?.approvedBy ?? [])} approved it before it went into ${base}` };
  if (yes.length) return { is: 'done', words: `Approved by ${people(yes)}` };
  if (pull.standing?.earlierBy.length) return { is: 'waiting', words: `${people(pull.standing.earlierBy)} approved an earlier commit. The newest one waits for approval` };
  if (pull.standing?.onlyBot) return { is: 'waiting', words: 'Only a bot approved it, and that does not count' };
  if (pull.status.is === 'waits-review' && pull.status.who.length) return { is: 'waiting', words: `Nobody approved it yet. A review of ${people(pull.status.who)} is asked` };
  if (pull.standing?.needsReview === false) return { is: 'waiting', words: 'Nobody approved it. The repository does not ask for it' };
  return { is: 'waiting', words: 'Nobody approved it yet' };
}

function checksFact(pull: AnyPull): Fact {
  const { checkCounts } = pull;
  const checks = checksOf(pull);
  const { passed = 0, running = 0, failed = 0 } = checkCounts ?? {};
  const all = passed + running + failed;
  if (checks === 'failed') return { is: 'way', words: all > 1 ? `${failed} of ${all} checks failed` : all ? 'The check failed' : 'A check failed', link: 'checks' };
  if (checks === 'running') return { is: 'waiting', words: all > 1 ? `${running} of ${all} checks still run` : all ? 'The check runs now' : 'Checks run now' };
  if (checks === 'none') return { is: 'waiting', words: 'No check ran, so nothing says that it works' };
  return { is: 'done', words: all > 1 ? `All ${all} checks passed` : all ? 'The check passed' : 'All checks passed' };
}

function commentsFact(pull: AnyPull): Fact {
  if (pull.merge?.stops.some(({ rule }) => rule === 'agent')) return { is: 'way', words: 'An answer of the agent waits for your yes', link: 'answer' };
  if (pull.openComments) return { is: 'way', words: openComments(pull), link: 'look' };
  const who = wordsWithApproval(pull);
  if (who) return { is: 'way', words: `${who} wrote something with the approval`, link: 'look' };
  const stop = pull.merge?.stops.find(({ rule }) => rule === 'comments');
  return stop ? { is: 'way', words: stop.why.replace(/\.$/, ''), link: 'look' } : { is: 'done', words: 'No open comments' };
}

function baseFact(pull: AnyPull, base: string, others: Fact[]): Fact {
  const allowed = pull.merge?.stops.find(({ rule, isForUser }) => rule === 'allowed' && !isForUser);
  const not = pull.standing ? pull.standing.not : pull.isDraft ? 'draft' : allowed || !pull.merge ? 'unknown' : null;
  switch (not) {
    case null: return { is: 'done', words: `Can go into ${base}` };
    case 'draft': return { is: 'way', words: `Cannot go into ${base} while it is a draft` };
    case 'clash': return { is: 'way', words: `Clashes with ${base}` };
    case 'behind': return { is: 'way', words: `Needs the newest commits of ${base} first` };
    case 'needs-queue': return { is: 'way', words: `Goes into ${base} through the merge queue, on GitHub` };
    case 'in-queue': return { is: 'waiting', words: `Is in the merge queue for ${base}` };
    case 'no-right': return { is: 'way', words: `Your account cannot merge into ${base}` };
    case 'no-way': return { is: 'way', words: 'The repository allows no way to merge it' };
    case 'unknown': return { is: 'waiting', words: `GitHub does not say yet whether it can go into ${base}` };
    case 'rules':
      return others.some(({ is }) => is !== 'done') ? { is: 'waiting', words: `Can go into ${base} once the rules of the repository are met` } : { is: 'way', words: 'Another rule of the repository holds it up. GitHub says which one', link: 'github' };
  }
}

export function factsOf(pull: AnyPull): Fact[] {
  const base = visible(pull.base);
  const three = [approvalFact(pull, base), checksFact(pull), commentsFact(pull)];
  const waits = pull.autoMerge?.isOn && pull.autoMerge.by === 'puffin' ? pull.autoMerge.waitsFor : null;
  // Only what is merely not there yet is gone over: never a request for changes, or an approval from before another base.
  const isHeld = asksChanges(pull) !== null || pull.merge?.stops.some(({ rule, waits: kind }) => (rule === 'approval' || rule === 'target') && !kind);
  const isSkipped = (at: number) => waits !== null && ((at === 0 && !waits.approval && !isHeld) || (at === 1 && !waits.checks));
  return [...three, baseFact(pull, base, three)].map((fact, at) => (fact.is !== 'done' && isSkipped(at) ? { ...fact, words: `${fact.words}. Auto merge does not wait for this` } : fact));
}

export const FACT_ICONS: Record<Is, { icon: IconName; says: string }> = { done: { icon: 'check_circle', says: 'Done: ' }, waiting: { icon: 'schedule', says: 'Waiting: ' }, way: { icon: 'error', says: 'In the way: ' } };

export const LINKS: Record<Link, { words: string; name: (number: number) => string }> = {
  look: { words: 'Look', name: (number) => `Look at the comments of pull request ${number}` },
  checks: { words: 'See the checks', name: (number) => `See the checks of pull request ${number} on GitHub` },
  github: { words: 'On GitHub', name: (number) => `Open pull request ${number} on GitHub` },
  answer: { words: 'Go to it', name: () => 'Go to the answer of the agent' },
};

// ---- Merging and auto merge ----

export const WAYS: Record<Way, string> = { squash: 'as one commit', merge: 'with a merge commit', rebase: 'commit by commit' };
export const WAY_NAMES: Record<Way, string> = { squash: 'As one commit', merge: 'With a merge commit', rebase: 'Commit by commit' };
export const WAY_MEANS: Record<Way, (base: string) => string> = {
  squash: () => 'All commits become one. GitHub calls it squash.',
  merge: () => 'All commits stay, and one more joins them.',
  rebase: (base) => `Each commit goes on top of ${base}. GitHub calls it rebase.`,
};

/** Under the tick to delete the branch. `isHere` is undefined when nothing says whether it is on this computer. */
export function deletesWhere(after: AnyPull['after'], isHere: boolean | undefined): string {
  if (after?.byGitHub) return `On ${theComputer()}. GitHub deletes its own by itself`;
  return isHere === undefined ? `On GitHub, and on ${theComputer()} if it is there` : isHere ? `On GitHub and on ${theComputer()}` : `On GitHub. It is not on ${theComputer()}`;
}

/** What happens with the branch, in the question before a merge. */
export function afterSays({ branch, after }: AnyPull, removes: boolean, isHere: boolean | undefined): string {
  const name = visible(branch);
  // That setting of the repository works whatever the tick says.
  const byGitHub = after?.byGitHub ? `GitHub deletes ${name} there by itself.` : null;
  if (!removes) return byGitHub ? `Puffin deletes nothing, but ${byGitHub}` : 'The branch stays.';
  if (byGitHub) return isHere === false ? byGitHub : `Then Puffin deletes ${name} on ${theComputer()}${isHere ? '' : ', if it is there'}. ${byGitHub}`;
  return `Then Puffin deletes ${name}, ${isHere === undefined ? `on GitHub, and on ${theComputer()} if it is there` : isHere ? `on GitHub and on ${theComputer()}` : 'on GitHub'}.`;
}

/** What Puffin would wait for and the user can go over, one sentence each, with what stays behind. */
export function inTheWay(stops: MergeStop[], behind: Behind, branch: string): { why: string; about: string | null }[] {
  const left = [
    behind.toPush ? `${plural(behind.toPush, 'commit')} of ${visible(branch)} ${behind.toPush > 1 ? 'are' : 'is'} only on ${theComputer()}. ${behind.toPush > 1 ? 'They stay' : 'It stays'} behind.` : null,
    behind.isResult ? 'A result of this chat is not in it yet.' : null,
    behind.isApart ? `${visible(branch)} has other commits here than on GitHub. They stay behind.` : null,
  ];
  return [...stops.map(({ why, about }) => ({ why, about })), ...left.flatMap((why) => (why ? [{ why, about: null }] : []))];
}

export const WAITS_WORDS = ({ approval, checks }: WaitsFor) => (approval && checks ? 'it is approved and all checks passed' : approval ? 'it is approved' : 'all checks passed');

/** Whether all that the user ticked is so already, so that it goes in right after their yes. */
export function goesAtOnce(pull: AnyPull, waits: WaitsFor, isByProject = false): boolean {
  const holds = pull.merge?.stops.some(({ waits: kind }) => kind === undefined) || pull.openComments > 0 || asksChanges(pull) !== null;
  return !isByProject && canMergeNow(pull) && !holds && (!waits.approval || approvers(pull).length > 0) && (!waits.checks || checksOf(pull) === 'passed');
}

/** What the user says yes to when they turn auto merge on. */
export function autoMeans(by: AutoMerge['by'], waits: WaitsFor, base: string, login: string): string[] {
  if (by === 'github') return [`GitHub merges it into ${base} as ${login}, once the rules of the repository allow it. When they ask for no approval, it goes in without one. Commits that come later go along.`];
  const first =
    waits.approval && waits.checks ? `once it is approved and all checks passed.`
      : waits.approval ? 'once it is approved. Checks do not count: it also goes in while they run, or when one failed.'
        : 'once all checks passed. Nobody has to approve it.';
  return [`Puffin merges it into ${base} as ${login}, ${first}`, 'It waits while somebody asks for changes, a comment is open, or work of an agent waits for you. The rules of the repository always count. A commit that comes later has to meet the same.'];
}

/** Under "Auto merge is on". */
export function autoOnSays(auto: AutoMerge, login: string | null, isPaused: boolean, isByProject: boolean): { title: string; icon: IconName | null; text: string } {
  const { by, way, waitsFor, who } = auto;
  const how = `${WAYS[way][0]!.toUpperCase()}${WAYS[way].slice(1)}.`;
  if (by === 'github') {
    const others = who && who !== login ? ` ${who} turned it on.` : ', also while Puffin is closed.';
    return { title: 'Auto merge is on', icon: null, text: `GitHub merges it once the rules of the repository allow it${who && who !== login ? '.' : ''}${others} ${how}` };
  }
  const text = isByProject ? `Puffin merges it by itself, as you chose for this project. It waits for an approval and all checks. ${how}` : `Puffin merges it once ${WAITS_WORDS(waitsFor)}, while it runs. ${how}`;
  return isPaused ? { title: 'Auto merge is paused', icon: 'pause_circle', text: `${text} Pull requests are paused, so it waits.` } : { title: 'Auto merge is on', icon: null, text };
}

// ---- After it ----

export function mergedBy({ byPuffin, by, base }: EndedPull, login: string | null): string {
  const into = base ? ` into ${visible(base)}` : '';
  if (byPuffin) return `Puffin merged it${into} for you.`;
  if (by && login && by.toLowerCase() === login.toLowerCase()) return `It was merged${into} under your name.`;
  return by ? `${by} merged it${into}.` : `It was merged${into}.`;
}

export interface SideSays {
  icon: IconName | 'working' | null;
  look: IconLook;
  /** For a screen reader, before the words. */
  says: string;
  words: string;
  isDim?: boolean;
}

export function sideSays(side: Side | null, branch: string, where: 'GitHub' | 'here'): SideSays {
  const name = visible(branch);
  const at = `on ${where === 'here' ? theComputer() : where}`;
  if (!side) return { icon: 'sync', look: '', says: '', words: `Looking whether ${name} is still ${at}…` };
  const why = side.why ? ` ${side.why}` : '';
  switch (side.is) {
    case 'removed': return { icon: 'check_circle', look: 'good', says: 'Done: ', words: `${name} is deleted ${at}` };
    case 'none': return { icon: null, look: '', says: '', words: where === 'here' ? `${name} was never ${at}` : `${name} is not on GitHub any more`, isDim: true };
    case 'going':
      return side.why ? { icon: 'schedule', look: '', says: 'Waiting: ', words: `${name} is still ${at}, and will be deleted.${why}` } : { icon: 'working', look: '', says: '', words: `Deleting ${name} ${at}…` };
    case 'stays':
      return side.why ? { icon: 'error', look: 'bad', says: 'In the way: ', words: `${name} is still ${at}.${why}` } : { icon: 'call_split', look: '', says: '', words: `${name} is still ${at}` };
    case 'unknown':
      return { icon: 'cloud_off', look: '', says: '', words: `Puffin does not know yet whether ${name} is deleted ${at}.${why}` };
  }
}

/** Both sides, as one row when Puffin deleted both. */
export function sidesOf(ended: EndedPull): (SideSays & { key: string })[] {
  const { there, here, branch } = ended;
  if (there.is === 'removed' && here.is === 'removed') return [{ key: 'both', icon: 'check_circle', look: 'good', says: 'Done: ', words: `${visible(branch)} is deleted, on GitHub and on ${theComputer()}` }];
  return [{ key: 'there', ...sideSays(there, branch, 'GitHub') }, { key: 'here', ...sideSays(here, branch, 'here') }];
}

/** Exactly the places that the button names, and that the click deletes in. */
export const deletableSides = ({ there, here }: EndedPull) => (['there', 'here'] as const).filter((side) => (side === 'there' ? there : here).canRemove);

/** The one button under them, which names where. Null when Puffin can delete it nowhere. */
export function deleteButton({ there, here }: EndedPull): string | null {
  if (!there.canRemove && !here.canRemove) return null;
  return there.canRemove && here.canRemove ? 'Delete it on GitHub and here' : there.canRemove ? 'Delete it on GitHub' : 'Delete it here';
}

// ---- The line above the reply box ----

export interface CardNow {
  url: string;
  number: number;
  head: Head;
  pull: AnyPull | undefined;
  ended: EndedPull | undefined;
  isPaused?: boolean;
}

export interface PullLine {
  url: string;
  icon: IconName | 'working';
  look: IconLook;
  title: string;
  words: string;
}

/** The first of these that a card is in gets the line. The others need nothing from the user now. */
const LINE: (Row | 'auto-off' | 'auto-on' | 'left-over')[] = ['ready', 'not-all', 'goes', 'merging', 'question', 'clash', 'changes', 'check', 'comments', 'behind', 'auto-off', 'auto-on', 'left-over'];

function lineKind({ head: { row }, pull, ended }: CardNow): (typeof LINE)[number] | null {
  if (ended) return ended.state === 'merged' && [ended.there, ended.here].some(({ is, why }) => is === 'stays' && why !== null) ? 'left-over' : null;
  if (LINE.includes(row)) return row;
  const auto = pull?.autoMerge;
  if (auto?.ended && !auto.isOn) return 'auto-off';
  return auto?.isOn && ['running', 'approval', 'no-check'].includes(row) ? 'auto-on' : null;
}

export function lineOfPulls(cards: CardNow[]): PullLine | null {
  const all = cards.flatMap((card) => {
    const kind = lineKind(card);
    return kind ? [{ card, kind }] : [];
  });
  const first = all.sort((a, b) => LINE.indexOf(a.kind) - LINE.indexOf(b.kind))[0];
  if (!first) return null;
  const { card: { url, number, head, pull, ended, isPaused }, kind } = first;
  const title = `Pull request ${number}:`;
  const base = visible(pull?.base ?? ended?.base ?? '');
  const line = (icon: PullLine['icon'], words: string, look: IconLook = ''): PullLine => ({ url, icon, look, title, words });
  if (kind === 'auto-off') return line('pause_circle', 'auto merge is off');
  if (kind === 'auto-on') {
    // GitHub goes by its own rules, which may ask for less, and no pause of Puffin holds it.
    const { by, waitsFor } = pull!.autoMerge!;
    if (by === 'github') return line('schedule', 'goes in by auto merge once the rules of the repository allow it');
    return isPaused ? line('pause_circle', 'auto merge is paused') : line('schedule', `goes in by auto merge once ${WAITS_WORDS(waitsFor)}`);
  }
  if (kind === 'left-over') return { url, icon: 'error', look: 'bad', title: `Pull request ${number} is merged,`, words: `but ${visible(ended!.branch)} is still there` };
  if (kind === 'goes' || kind === 'merging') return line('working', 'is being merged');
  return line(head.icon, waitsIn(head.row, pull, base), head.look);
}

// ---- Whether the work of the chat is done ----

export interface ChatNow {
  cards: CardNow[];
  /** A result can still be accepted. */
  hasResult: boolean;
  /** A branch with commits after its merge. */
  cameAfter: { branch: string; base: string } | null;
  /** A branch of the chat without a pull request. */
  noPull: string | null;
  /** An agent or a team works or was stopped halfway, or something asks the user. */
  isBusy: boolean;
  /** Where the chat stands, and whether that branch is merged. */
  /** Every branch that the chat goes on with, and whether all are merged: only then a message starts a new one. */
  current: { branches: string[]; isMerged: boolean } | null;
}

export interface Done {
  isDone: boolean;
  words: string;
  /** The last sentence, about what a new message starts. */
  next: string;
  go: { label: string; to: 'card'; url: string } | { label: string; to: 'result' | 'branch'; branch?: string } | null;
}

export function doneOf({ cards, hasResult, cameAfter, noPull, isBusy, current }: ChatNow): Done | null {
  const state = (card: CardNow) => (card.ended?.state ?? (card.head.row === 'merged' || card.head.row === 'closed' ? card.head.row : 'open'));
  const merged = cards.filter((card) => state(card) === 'merged');
  if (!merged.length) return null;
  const open = cards.filter((card) => state(card) === 'open');
  const closed = cards.filter((card) => state(card) === 'closed');
  const numbers = merged.map(({ number }) => number).sort((a, b) => a - b);
  const many = numbers.length === cards.length ? `All ${numbers.length}` : `${numbers.length} of ${cards.length}`;
  const are = numbers.length === 1 ? `Pull request ${numbers[0]} is merged` : numbers.length <= 3 ? `Pull requests ${listed(numbers.map(String))} are merged` : `${many} pull requests are merged`;
  const base = visible(merged[0]!.ended?.base || merged[0]!.pull?.base || 'the default branch');
  const next = isBusy ? '' : current?.isMerged ? 'A new message starts a new branch from the default branch.' : current && !closed.length && !hasResult ? `A new message goes on with ${listed(current.branches.map(visible))}.` : '';
  const not = (words: string, go: Done['go'] = null): Done => ({ isDone: false, words, next, go });
  // The lowest of these that is so counts: what could be lost comes first.
  if (noPull) return not(`${are}. ${visible(noPull)} has no pull request yet.`, { label: 'Look at the branch', to: 'branch', branch: noPull });
  const kept = merged.find(({ ended }) => ended && (ended.here.hasMore || ended.there.hasMore))?.ended;
  if (kept && !cameAfter) return not(`${are}, but ${visible(kept.branch)} has commits that are not in ${base}.`, { label: 'Look at the branch', to: 'branch', branch: kept.branch });
  if (cameAfter) return not(`${are}, but commits of ${visible(cameAfter.branch)} came after it and are not in ${visible(cameAfter.base)}.`, { label: 'Look at the branch', to: 'branch', branch: cameAfter.branch });
  if (hasResult) return not(`${are}, but a result of this chat is not accepted yet.`, { label: 'Go to the result', to: 'result' });
  if (closed.length) return not(`${are}. ${closed[0]!.number} was closed without a merge, so its work is not in ${base}.`);
  if (open.length > 1) return not(`${merged.length} of ${cards.length} pull requests ${merged.length === 1 ? 'is' : 'are'} merged. ${listed(open.map(({ number }) => String(number)))} are still open.`, { label: `Go to ${open[0]!.number}`, to: 'card', url: open[0]!.url });
  if (open.length) {
    const [one] = open;
    return not(`${are}. ${one!.number} is still open: ${waitsIn(one!.head.row, one!.pull, base)}.`, { label: `Go to ${one!.number}`, to: 'card', url: one!.url });
  }
  return isBusy ? null : { isDone: true, words: `${are}${numbers.length > 1 ? '' : ` into ${base}`}.`, next, go: null };
}
