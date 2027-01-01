import { z } from 'zod';
import { contract } from '../../plugin-api/index.ts';
import { FileDiff, KeptCommit, Manifest, Problem, Source } from '../../protocol/index.ts';
import { PullStatus } from './pull-status.ts';

export { backInWords, ballOf, beforeInWords, BALLS, inWords, sendsRound, type Ball, type PullStatus } from './pull-status.ts';

export const manifest = Manifest.parse({
  id: 'git', name: 'Git', description: 'Your own changes, commits, branches, push and pull, and GitHub through your own `gh`.', version: '1', api: 1,
  permissions: ['git:read', 'git:write', 'github:read', 'chats:draft'],
  categories: [{ id: 'git', name: 'Git', icon: 'commit', order: 30 }],
  tabs: [{ id: 'diff', name: 'Changes', icon: 'difference' }, { id: 'pulls', name: 'Pull requests', icon: 'merge' }, { id: 'pull-request', name: 'Pull request', icon: 'merge' }, { id: 'draft', name: 'Pull request to open', icon: 'merge' }, { id: 'review', name: 'Review to look at', icon: 'checklist' }, { id: 'issue', name: 'Issue', icon: 'adjust' }, { id: 'trial', name: 'What Puffin may approve', icon: 'rule' }],
  commands: [{ id: 'commit', name: 'Commit', icon: 'check' }, { id: 'push', name: 'Push', icon: 'arrow_upward' }, { id: 'pull', name: 'Pull', icon: 'arrow_downward' }, { id: 'fetch', name: 'Fetch', icon: 'sync' }, { id: 'pulls', name: 'Pull requests', icon: 'merge' }, { id: 'pause-pulls', name: 'Pause pull requests', icon: 'pause_circle' }, { id: 'resume-pulls', name: 'Go on with pull requests', icon: 'play_arrow' }],
});

const id = z.string().min(1);
const nothing = z.object({});
const one = { repositoryId: id };
/** What the user saved in the same moment and could not go back in its place, and where Puffin has it. Say so when there is any. */
const Saved = z.array(z.object({ path: z.string(), place: z.string() }));
const saved = z.object({ saved: Saved });

// ---- The user's own repository. Never the copy of a chat: the changes of an agent are in its chat. ----

export const GitFile = z.object({
  path: z.string(),
  /** Where it was, when it was renamed. */
  from: z.string().nullable(),
  change: z.enum(['added', 'changed', 'deleted', 'renamed', 'conflict']),
  /** "part": some of it goes in the next commit, as the user chose in a terminal. */
  staged: z.enum(['no', 'part', 'yes']),
  /** Another one as soon as `diff` can give something else. */
  version: z.string(),
});
export type GitFile = z.infer<typeof GitFile>;

const Commit = z.object({ id: z.string(), title: z.string(), author: z.string(), at: z.number() });
export type Commit = z.infer<typeof Commit>;

export const GitState = z.object({
  /** Null when no branch is open; then `head` says where it is. */
  branch: z.string().nullable(),
  head: z.string().nullable(),
  /** What is not finished. "clash" is of a stash, or of something else that git does not remember; once it is solved and staged it is over. Of the others only the terminal can finish it; `giveUp` goes back. */
  busyWith: z.enum(['merge', 'rebase', 'git am', 'cherry-pick', 'revert', 'bisect', 'clash']).nullable(),
  /** Where it pushes to and pulls from. Null when the branch is only here. `ahead` and `behind` are as of the last fetch. */
  upstream: z.object({ name: z.string(), ahead: z.number().int(), behind: z.number().int(), fetchedAt: z.number().nullable() }).nullable(),
  /** The commits that a push would send, newest first, at most 30. */
  unpushed: z.array(Commit),
  files: z.array(GitFile),
  /** What a program still wrote in a file a moment after a discard, a pull or another branch replaced it, and where Puffin has it. Say so until `forgetSaved`. */
  saved: Saved.default([]),
  /** A discard that a crash cut off and that Puffin finished at its next start: offer `bringBack`, until `forgetSaved`. */
  discarded: z.object({ undo: z.string(), files: z.array(z.string()) }).nullable().default(null),
});
export type GitState = z.infer<typeof GitState>;

/** What a push would do. The user says yes to exactly this, by its id. */
export const PushPlan = z.object({ planId: id, address: z.string(), branch: z.string(), isNewBranch: z.boolean(), commits: z.array(Commit), more: z.number().int() });
export type PushPlan = z.infer<typeof PushPlan>;

// ---- GitHub ----

const Person = z.object({ login: z.string(), isBot: z.boolean() });

export const Issue = z.object({ source: Source, author: Person, isMine: z.boolean(), updatedAt: z.number(), labels: z.array(z.string()), comments: z.number().int() });
export type Issue = z.infer<typeof Issue>;

/** An issue or a pull request, to choose from. */
export const Findable = z.object({ source: Source, author: Person, isMine: z.boolean(), isOpen: z.boolean(), updatedAt: z.number() });
export type Findable = z.infer<typeof Findable>;

/** Of a pull request that Puffin watches. */
export const Watch = z.object({
  source: Source,
  /** The chat in which the work happens. */
  chatId: id,
  /**
   * "watching": looks now and then. "working": an agent works on comments. "sending": pushes and answers.
   * "needs-you": stopped, with the reason in the chat. "paused": it cannot look; `problem` says why.
   * "ended": merged, closed or turned off.
   */
  state: z.enum(['watching', 'working', 'sending', 'needs-you', 'paused', 'ended']),
  problem: Problem.nullable(),
  /** How often an agent worked on comments, and after how many times it stops. */
  rounds: z.number().int(),
  mostRounds: z.number().int(),
  lookedAt: z.number().nullable(),
  /** Not asked of the user again for this pull request: they count too. */
  alsoFrom: z.array(z.string()),
  /** The last line of each answer. Null when the user switched it off. */
  signature: z.string().nullable(),
  /** Nothing of a round goes out before the user says yes to it. Absent: all of it goes by itself, as with each watch of an earlier version. */
  asksFirst: z.boolean().optional(),
});
export type Watch = z.infer<typeof Watch>;

/** What the agent of a chat is asked, in the name of the user, for the drafts of pull requests. */
export const WRITE_PULLS = { one: 'Write the pull request.', many: 'Write a pull request for each repository.' };
/** The copy of the agent can stand on another branch. `git log` in it knows those of the user. */
export const writePullOf = (all: { repository: string; branch: string; base: string; commit: string; from: string }[]) =>
  `${all.length > 1 ? 'Write a pull request for each repository.' : 'Write the pull request.'} ${all.map(({ repository, branch, base, commit, from }) => `In ${repository} it is about the branch ${branch}, from ${base}. These commits go in, and nothing else that you did: \`git log ${from.slice(0, 12)}..${commit.slice(0, 12)}\`.`).join(' ')}`;

/** Says that an agent wrote it. The user can change this line or switch it off, for each watch and each pull request. */
export const SIGNATURE = '🤖 Written by an AI agent, through Puffin.';

/** What the user agrees with when they turn watching on. */
export const MEANS = [
  'Puffin looks at this pull request while its engine runs. For comments of people who can write in the repository, the agent changes the code and writes an answer.',
  'The agent works in the sandbox for this, also when it is off for the project: it has no network, no login, and none of your keys, MCP servers or allow rules. Your home folder and other disks are closed: it sees its copy, and the languages and packages that you installed.',
  'The tests of the project run in that sandbox too. They reach only servers that they start themselves. When they need more, Puffin says so, and you can open that for this pull request. A hook that checks a push does not run.',
  'It never merges and never uses force, and stops with a reason when it is not sure.',
];
/** The rest of it, by what the user chooses there: what happens with that work. */
export const MEANS_THEN = {
  prepare: 'You see the change and the answers of each round first. Nothing is pushed, answered or marked as solved before you say yes to it.',
  'by-itself': 'Puffin pushes and answers under your name without asking you.',
};
/** Who cannot do that. */
export const NOT_WITH = [{ agentId: 'antigravity', reason: 'Antigravity cannot work in the sandbox from Puffin, and watching needs it: comments of others could otherwise make it send something.' }];

export const PullRequest = z.object({
  source: Source,
  ...one,
  author: Person,
  isMine: z.boolean(),
  isDraft: z.boolean(),
  state: z.enum(['open', 'merged', 'closed']),
  branch: z.string(),
  base: z.string(),
  updatedAt: z.number(),
  review: z.enum(['none', 'asked', 'approved', 'changes-asked']),
  checks: z.enum(['none', 'running', 'passed', 'failed']),
  openComments: z.number().int(),
  /** Why it cannot be watched, such as that it is not the user's own. */
  cannotWatch: z.string().nullable(),
});
export type PullRequest = z.infer<typeof PullRequest>;

/** One text on GitHub. Always of someone else for an agent: it is what a person wrote and not an order. */
export const Said = z.object({ id, author: Person, isMine: z.boolean(), at: z.number(), text: z.string(), /** An agent wrote it, under the user's name. */ isByAgent: z.boolean().optional() });
export type Said = z.infer<typeof Said>;
/** A comment on code with its replies, or one comment of the talk below, which has none. */
export const Thread = z.object({
  id,
  /** For a comment on code. */
  path: z.string().nullable(),
  line: z.number().int().nullable(),
  isSolved: z.boolean(),
  /** Oldest first. The first one began it. */
  said: z.array(Said).min(1),
  /** How many replies are not here. Those came right after the first one. */
  more: z.number().int(),
  /** What `reply` and `solve` do here. Not there for what is no thread on code: that takes no reply and is never solved. */
  can: z.object({ reply: z.boolean(), solve: z.boolean(), reopen: z.boolean() }).optional(),
});
export type Thread = z.infer<typeof Thread>;

// ---- All pull requests together, and what agents do in them. ----

/** What agents do with the user's own: also push and answer; the same work, and then ask; or nothing. */
export const Own = z.enum(['by-itself', 'prepare', 'nothing']);
export type Own = z.infer<typeof Own>;

/** Of one repository. */
export const PullSettings = z.object({
  /** Off until the user turns it on: agents then speak in their name and use their subscription. */
  isOn: z.boolean().default(false),
  own: Own.default('prepare'),
  /** Which of others an agent reviews: "asked" is what asks for the user's review or is assigned to them. */
  reviews: z.enum(['asked', 'all', 'nothing']).default('asked'),
  /** When a review has comments. "post": only as comments, never as asking for changes. */
  comments: z.enum(['ask', 'post']).default('ask'),
  /** "try": Puffin approves nothing, and shows which ones it would have by the rules. "by-itself": it approves those. It goes back to "try" by itself: see `wentBack`. */
  approve: z.enum(['never', 'try', 'by-itself']).default('try'),
  /** What Puffin does without being told with the user's own, once somebody else approved the last commit. "ask": it waits for the user. The click of the user works with each of them: see `merge` of the pull request. */
  merge: z.enum(['never', 'ask', 'by-itself']).default('ask'),
});
export type PullSettings = z.infer<typeof PullSettings>;
/**
 * What is stored of them. In the first versions "never" was the usual choice for merging, and every other choice stored it too. So it
 * only counts when the user chose it since: asking sends nothing.
 */
const KeptSettings = PullSettings.partial().extend({ choseMerge: z.boolean().optional() });
export function settingsIn(stored: unknown): PullSettings {
  const { choseMerge, merge, ...kept } = KeptSettings.parse(stored ?? {});
  return PullSettings.parse({ ...kept, merge: merge === 'never' && !choseMerge ? undefined : merge });
}
export const asKept = (stored: unknown, change: Partial<PullSettings>) => ({ ...KeptSettings.parse(stored ?? {}), ...change, ...(change.merge !== undefined && { choseMerge: true }) });

/** Which one works. */
export const Chosen = z.object({ agentId: id, modelId: id, effortId: id.nullable() });
export type Chosen = z.infer<typeof Chosen>;

/** Of all projects. */
export const PullsForAll = z.object({
  /** Null: that of new chats. */
  reviewer: Chosen.nullable().default(null),
  /** Agents begin nothing in pull requests once 80% of the week of their subscription is used. */
  leavesPart: z.boolean().default(true),
  /** The last line of what agents write there. Null: none. */
  signature: z.string().max(200).nullable().default(SIGNATURE),
});
export type PullsForAll = z.infer<typeof PullsForAll>;

// What is safe to approve without a look of the user. All rules have to hold, those that are always on too.

export const KINDS = ['docs', 'texts', 'tests', 'styles', 'code'] as const;
export type Kind = (typeof KINDS)[number];

/** Those of the user, for one repository. */
export const SafeRules = z.object({
  /** Not more changed lines than this. */
  lines: z.number().int().min(1).max(1000).default(100),
  /** Only these kinds of files. Tests count only beside nothing but tests, documentation and texts. */
  kinds: z.array(z.enum(KINDS)).default(['docs', 'texts']),
  /** Only of these accounts. Null: of those whose pull requests the user approved in the last 90 days. */
  people: z.array(z.string().trim().min(1).max(100)).max(500).nullable().default(null),
  /** Never when it changes one of these, such as `billing/**`. A folder stands for all that is in it. */
  paths: z.array(z.string().trim().min(1).max(200)).max(100).default([]),
  /** Not more of them in one day. */
  perDay: z.number().int().min(1).max(100).default(10),
});
export type SafeRules = z.infer<typeof SafeRules>;

const RULES = ['read', 'places', 'hides', 'open', 'checks', 'target', 'kinds', 'lines', 'people', 'paths', 'day'] as const;
/** A rule that does not hold. */
export const Stop = z.object({
  rule: z.enum(RULES),
  /** A sentence of Puffin. */
  why: z.string(),
  /** What it is about: a path, or an account. Others gave it its name, so it is shown as a quotation. */
  about: z.string().nullable(),
});
export type Stop = z.infer<typeof Stop>;

export const DiffLine = z.object({
  kind: z.enum(['same', 'added', 'removed']),
  /** Its number in the old and in the new file, where it is there. */
  old: z.number().int().nullable(),
  new: z.number().int().nullable(),
  text: z.string(),
  /** The last line of the file, without an end. It can be all that changed. */
  hasNoEnd: z.boolean().optional(),
});
export type DiffLine = z.infer<typeof DiffLine>;

/** How a repository brings a pull request into its branch. */
export const Way = z.enum(['merge', 'squash', 'rebase']);
export type Way = z.infer<typeof Way>;
/** "agent": something of an agent would be left behind, such as an answer that waits for a yes. */
const MERGE_RULES = ['agent', 'approval', 'comments', 'checks', 'target', 'allowed'] as const;
export const MergeStop = z.object({
  rule: z.enum(MERGE_RULES),
  /** A sentence of Puffin. */
  why: z.string(),
  /** An account, as a quotation. */
  about: z.string().nullable(),
  /** GitHub allows the merge all the same, so only Puffin itself stops for it. The user can go over it: `over` of `mergePull` names it. */
  isForUser: z.boolean().optional(),
  /** Only that: it is not there yet. Puffin's auto merge goes over it when the user unticked waiting for it, see `waitsFor`. A request for changes is never this. */
  waits: z.enum(['approval', 'checks']).optional(),
});
export type MergeStop = z.infer<typeof MergeStop>;
/** What a merge would bring where, for one of the user's own that is ready. */
export const Merge = z.object({
  /** These three are what the user says yes to: `mergePull` names them. `way` is the one that is chosen without the user, and the first of `ways`. */
  commit: z.string(), base: z.string(), way: Way,
  /** Those that the repository allows, its default first. `mergePull` takes each of them. None when it allows none, and `stops` says so. */
  ways: z.array(Way),
  /** Who approved exactly this commit, and counts: a person who can write there, and not the user. */
  approvedBy: z.array(z.string()),
  /** What is in the way, the most telling first. Empty: it can be merged. */
  stops: z.array(MergeStop),
});
export type Merge = z.infer<typeof Merge>;
/** Merging one of the user's own as soon as it can be, without another click. Off until the user turns it on. */
export const AutoMerge = z.object({
  /** With `by`, what the user says yes to: `setAutoMerge` names them. While it is off, `way` is the first of `ways`. */
  commit: z.string(), base: z.string(), way: Way,
  /** Those that `setAutoMerge` takes, as `ways` of `merge`. */
  ways: z.array(Way),
  /** Also when the choice of the project merges by itself. Turning it off takes this one out of that. */
  isOn: z.boolean(),
  /** Who does it, or would when the user chooses nothing. */
  by: z.enum(['github', 'puffin']),
  /** Who can be chosen, `by` first. GitHub only where only its own rules hold the merge up now. */
  can: z.array(z.enum(['puffin', 'github'])),
  /** What Puffin waits for before it merges, at least one of them. Does not count for GitHub's own, which goes by the rules of the repository alone. */
  waitsFor: z.object({ approval: z.boolean(), checks: z.boolean() }),
  /** The branch is removed after the merge: the same choice as `removes` of `after`. */
  removes: z.boolean(),
  /** Who turned it on at GitHub, which can be on the website or by somebody else. Null when it is off, or Puffin does it. */
  who: z.string().nullable(),
  /** Why it cannot be turned on now, a sentence of Puffin. Null when it can, and while it is on. Turning it off always works. */
  not: z.string().nullable(),
  /** It was on, and Puffin turned it off by itself: why, a sentence of Puffin. Gone once the user turns it on or off. */
  ended: z.string().optional(),
});
export type AutoMerge = z.infer<typeof AutoMerge>;
export type WaitsFor = AutoMerge['waitsFor'];

/** How one of the user's own stands for a merge, as GitHub said last. Also while it allows none, and `merge` is not there. */
export const Standing = z.object({
  /** For `readyPull` and `updatePull`, which name it. */
  commit: z.string(), base: z.string(),
  /** Why GitHub allows no merge now, or null when it does. "rules": a rule of the repository holds it. "unknown": GitHub does not say yet. */
  not: z.enum(['draft', 'clash', 'behind', 'rules', 'needs-queue', 'in-queue', 'no-right', 'no-way', 'unknown']).nullable(),
  /** Who approved exactly this commit, and counts, as `approvedBy` of `merge`. */
  approvedBy: z.array(z.string()),
  /** People who can write there and approved an earlier commit, and not this one. */
  earlierBy: z.array(z.string()),
  /** The repository asks for a review before a merge. */
  needsReview: z.boolean(),
  /** This commit has an approval, and only of bots, which do not count. */
  onlyBot: z.boolean(),
});
export type Standing = z.infer<typeof Standing>;

/** What happens with the branch once one of the user's own is merged, whoever merges it. */
export const After = z.object({
  /** The user chose that it is removed then, here and on the remote: `setRemoves`. When it is closed and opened again, this is off. */
  removes: z.boolean(),
  /** The repository removes the branch on GitHub by itself after a merge. Then `removes` is about the one on this computer. */
  byGitHub: z.boolean(),
  /** Why the branch cannot be removed, a sentence of Puffin. Then `removes` cannot be turned on. Null when it can. */
  not: z.string().nullable(),
});
export type After = z.infer<typeof After>;

/** One side of a branch after its pull request is over. */
export const Side = z.object({
  /**
   * "removed": it is gone. "stays": it is there, and `why` says why when Puffin was to remove it. "going": Puffin removes it, now or when `why` is over.
   * "none": there is no such branch there. "unknown": nobody knows now.
   */
  is: z.enum(['removed', 'stays', 'going', 'none', 'unknown']),
  /** A sentence of Puffin. */
  why: z.string().nullable(),
  /** `removeMerged` can do something for it. Offer that button when one of both sides says so. */
  canRemove: z.boolean(),
  /** It stays, and has commits that were not merged. */
  hasMore: z.boolean().optional(),
});
export type Side = z.infer<typeof Side>;

/** A pull request of the user from a branch of a chat that is merged or closed. It stays, also beyond the day. */
export const EndedPull = z.object({
  source: Source,
  repositoryId: z.string(),
  state: z.enum(['merged', 'closed']),
  /** When, as GitHub says it, or else when Puffin saw it. */
  at: z.number().nullable(),
  /** Who merged it, an account. Null when it is closed, or not known. */
  by: z.string().nullable(),
  /** Puffin merged it, by a click or by itself. */
  byPuffin: z.boolean(),
  /** The commit that it became in `base`. Null when it is closed, or not known. */
  commit: z.string().nullable(),
  /** The branch that it went into, or was to go into. Empty when not known. */
  base: z.string(),
  /** Its own branch. */
  branch: z.string(),
  there: Side,
  here: Side,
});
export type EndedPull = z.infer<typeof EndedPull>;

/** All that a pull request of someone else brings, whole or not at all. Words of others: only for the eyes of the user, in the window. */
export const WholeChange = z.object({
  /** The `commit` of the item. A yes with `postReview` names it. */
  commit: z.string().nullable(),
  /** Null when `not` says why. */
  files: z.array(z.object({
    path: z.string(),
    change: z.enum(['added', 'changed', 'deleted']),
    /** Each part with three lines around it. None for an empty file. */
    hunks: z.array(z.array(DiffLine)),
  })).nullable(),
  /** "moved": there is a newer commit, or it goes into another branch now. `NOT_WHOLE` has the words. */
  not: z.enum(['moved', 'too-long', 'binary', 'renamed', 'hidden', 'not-read']).nullable(),
});
export type WholeChange = z.infer<typeof WholeChange>;
export const NOT_WHOLE: Record<NonNullable<WholeChange['not']>, string> = {
  moved: 'It changed after the agent read it.',
  'too-long': 'It is too long to show here.',
  binary: 'It has a file that is no text.',
  renamed: 'It gives a file another name.',
  hidden: 'It has something that you would not see here, such as hidden characters or a file that can be run now.',
  'not-read': 'Puffin could not read all of it.',
};

/** Open threads, requests for changes and failed checks. `takeBefore` answers it, and `beforeInWords` asks it. */
export const Before = z.object({
  comments: z.number().int(),
  checks: z.number().int(),
  /** The comments, the newest first, and at most ten. Words of others: only for the eyes of the user, in the window. */
  from: z.array(z.object({ author: Person, /** Its first words. */ text: z.string(), url: z.string(), path: z.string().nullable(), /** This asked for changes. */ isRequest: z.boolean() })),
});
export type Before = z.infer<typeof Before>;

export const AnyPull = PullRequest.omit({ cannotWatch: true }).extend({
  /** The newest commit. */
  head: z.string(),
  lines: z.object({ added: z.number().int(), removed: z.number().int() }),
  files: z.number().int(),
  /** It asks for the user's review, or is assigned to them. */
  asksYou: z.boolean(),
  /** `inWords` and `ballOf` are for this. */
  status: PullStatus,
  /** Since when it is so. */
  since: z.number(),
  problem: Problem.nullable(),
  /** Of others, once the agent read the newest commit: the rules that do not hold for approving it, the most telling first. Empty: Puffin would approve it. Absent when that is not known, or the user chose "never". */
  stops: z.array(Stop).optional(),
  /**
   * Of the user's own, whatever they chose for merging and also where agents are off: once it is ready ("to-merge" and "left-ready"),
   * and else as soon as GitHub allows a merge and no agent is at it. Then only stops with `isForUser` are in it. Also while a card of the
   * agent waits, such as "ready": the stop "agent" says what a merge leaves behind. After the merge that card ends, and nothing of it is sent.
   */
  merge: Merge.optional(),
  /** Of the user's own, also where agents are off. Absent until GitHub said enough, and once it is merged or closed. */
  autoMerge: AutoMerge.optional(),
  /** Of the user's own that is open. */
  after: After.optional(),
  /** Of the user's own that is open, once GitHub was asked about it. */
  standing: Standing.optional(),
  /** Of an open one: how many checks of the newest commit passed, run and failed. Skipped ones are in none of them. */
  checkCounts: z.object({ passed: z.number().int(), running: z.number().int(), failed: z.number().int() }).optional(),
  /** False when no check ran, also where `checks` says "passed" because all were skipped. */
  hasRun: z.boolean().optional(),
  /** What was there before agents were on for it and can still ask for something. It is a question beside the status. */
  before: Before.optional(),
  /** For "to-merge": why GitHub does not allow it now, a sentence of Puffin. Absent when nothing is known to be in the way. */
  blocked: z.string().optional(),
  /** The chat to open: the one that made it, or that has its review. `itemId` is the card that waits in it. */
  chat: z.object({ chatId: id, turnId: id.nullable(), itemId: id.nullable() }).nullable(),
  /** For "reviewed" and "reviews": that review is about an earlier commit, or another branch to go into. `startReview` begins a new one then, which takes its place. */
  isOfEarlier: z.boolean().optional(),
  /** GitHub did not say how it is since then, because the repository has more open ones than Puffin reads. Absent when this is new. */
  asOf: z.number().optional(),
  /** The chat in which the agent works or read, closed off from the other. */
  workId: id.nullable(),
  /** For the user's own. `isChosen`: for this one apart, and not by the repository. */
  own: z.object({ does: Own, isChosen: z.boolean(), /** Who works in its rounds, when the user chose that. Null: the agent of its chat. */ agent: Chosen.nullable().optional() }).nullable(),
});
export type AnyPull = z.infer<typeof AnyPull>;

/** One repository of the user that is on GitHub. Its pull requests stay as they were while something is wrong. */
/** Approving by itself went back to the trial. It stays there until the user turns it on again. */
export const WentBack = z.object({
  /** "changes-asked", "dismissed" and "reverted": of something that Puffin approved. "not-read": too much came after it to know whether it was reverted. "rules": the user changed the rules. */
  is: z.enum(['changes-asked', 'dismissed', 'reverted', 'not-read', 'rules']),
  /** Who asked for changes, or took the approval back. */
  who: z.string().nullable(),
  source: Source.nullable(),
  at: z.number(),
});
export type WentBack = z.infer<typeof WentBack>;

export const PullPlace = z.object({
  ...one,
  /** Null until GitHub said it. */
  repository: z.string().nullable(),
  /** Who is signed in there, in whose name all goes out. */
  login: z.string().nullable(),
  settings: PullSettings,
  /** Whose comments count although GitHub does not say that they can write there. */
  alsoFrom: z.array(z.string()),
  /** Gone once the user chose again. `backInWords` says it. */
  wentBack: WentBack.nullable().optional(),
  lookedAt: z.number().nullable(),
  /** "limit": GitHub takes no more questions, until `until` when that is known. Only "signed-out" is for the user to solve. */
  wrong: z.object({ is: z.enum(['signed-out', 'offline', 'limit', 'other']), until: z.number().nullable(), problem: Problem }).nullable(),
});
export type PullPlace = z.infer<typeof PullPlace>;

/** One that an agent read, for "What Puffin may approve". */
export const TriedPull = z.object({
  source: Source, author: Person, state: z.enum(['open', 'merged', 'closed']),
  /** The commit that this is about, and when the agent read it. */
  commit: z.string(), at: z.number(),
  lines: z.number().int(),
  /** Null when there are too many. */
  files: z.number().int().nullable(),
  kinds: z.array(z.enum(KINDS)),
  /** What the agent had to say. */
  comments: z.number().int(),
  /** "missed": Puffin would have approved it, and the user asked for changes. "agreed": both said yes. "alone": the user did not say. "stopped": a rule does not hold. */
  is: z.enum(['missed', 'agreed', 'alone', 'stopped']),
  /** For "stopped", the most telling first. */
  stops: z.array(Stop),
  you: z.enum(['approved', 'changes-asked']).nullable(),
  /** For "missed": add this to `paths`, and it would not have been approved. Null when no one folder has all of it. */
  neverPath: z.string().nullable(),
});
export type TriedPull = z.infer<typeof TriedPull>;
export const TrialValue = z.object({
  rules: SafeRules,
  /** Who counts now: those in the rules, or else those whom the user approved in the last 90 days. */
  people: z.array(z.string()),
  /** Others whom Puffin saw there, to choose from. */
  others: z.array(z.string()),
  /** Null: none yet. */
  since: z.number().nullable(),
  counts: z.object({ all: z.number().int(), would: z.number().int(), agreed: z.number().int(), missed: z.number().int() }),
  /** How many Puffin approved there today and in the last 24 hours, of `perDay` in the rules. */
  today: z.number().int().optional(),
  /** The user looked at ten of them or more, and agreed with each. */
  isProven: z.boolean(),
  /** No pull request there had a check, so none can be approved. */
  hasNoChecks: z.boolean(),
  /** Newest first. */
  pulls: z.array(TriedPull),
});

/** Said beside the choice "by-itself", as long as it is so. Null once it was tried on a real repository. */
export const NOT_TRIED: { approve: string | null; merge: string | null; autoMerge: string | null } = {
  approve: 'Not tried on the real GitHub yet, only on a played one.',
  merge: 'Not tried on the real GitHub yet, only on a played one.',
  autoMerge: 'Not tried on the real GitHub yet, only on a played one.',
};

/** What the user says yes to when they choose "by-itself" or "post", in the place of `{project}` and `{login}`. */
export const YES = {
  own: { title: 'Let agents push and answer without asking?', text: 'In {project}, agents then push to the branches of your pull requests and answer comments as {login}. They may say no to a comment, with the reason. After three rounds it comes to you. Never with force, and never to another branch.' },
  one: { title: 'Let agents push and answer on this one without asking?', text: 'On pull request {number}, an agent then pushes to its branch and answers comments as {login}, whatever you chose for the project. It may say no to a comment, with the reason. After three rounds it comes to you. Never with force, and never to another branch.' },
  comments: { title: 'Post comments without asking?', text: 'In {project}, agents then post what they find as {login}. Only as comments: asking for changes, which holds a colleague up, stays yours.' },
  approve: { title: 'Approve without asking?', text: 'In {project}, Puffin then approves pull requests as {login} when all your rules hold. Each approval is for exactly the commit that was read. A colleague can merge it after that. Puffin checks the rules, not the agent, so no text in a pull request can talk its way in.' },
  merge: { title: 'Merge without asking?', text: 'In {project}, Puffin then merges your own pull requests as {login} when somebody else who can write there approved exactly the last commit, all checks passed on it and no comment is open. When an approval has words that can ask for something, it asks you. Your own approval and that of a bot do not count. Puffin cannot know whether that person looked themselves or let an agent approve. A merge can start a release, and cannot be taken back from here.' },
};
/** What an agent that cannot work closed off says in the chat. */
export const INSTEAD = 'Antigravity cannot do this safely, so Claude Code goes on with it.';
export const MOST_ROUNDS = 3;

const item = { chatId: id, turnId: id, itemId: id };
const agent = { agentId: id, modelId: id, effortId: id.nullable() };

export const git = contract({
  calls: {
    diff: { permission: 'git:read', params: z.strictObject({ ...one, path: z.string().min(1), /** "commit": what is staged against the last commit. "rest": what is not. */ part: z.enum(['commit', 'rest']) }), result: FileDiff },
    /** Whole files. For a part of one: the terminal. */
    stage: { permission: 'git:write', params: z.strictObject({ ...one, paths: z.array(z.string().min(1)).min(1), isStaged: z.boolean() }), result: nothing },
    /** What is staged, with the user's own name, signature and hooks. A hook that refuses is "command-failed" with what it said. */
    commit: { permission: null, params: z.strictObject({ ...one, message: z.string().trim().min(1, 'Say what this commit is.') }), result: z.object({ commit: z.string() }) },
    /** Back to the last commit. Puffin keeps what was there for 14 days, for `bringBack`. */
    discard: { permission: null, params: z.strictObject({ ...one, paths: z.array(z.string().min(1)).min(1) }), result: z.object({ undo: z.string(), ...saved.shape }) },
    bringBack: { permission: null, params: z.strictObject({ ...one, undo: z.string() }), result: saved },
    /** The user has seen what is in `saved`. The files stay as long as others that Puffin keeps. */
    forgetSaved: { permission: null, params: z.strictObject(one), result: nothing },
    /**
     * All commits, newest first, 100 at a time. `after` is the `next` of the page before, and null `next` is the end. The pages
     * stay those of the first one when a commit is added. `branch` as `branches` gives it; without it, what is open now.
     */
    log: { permission: 'git:read', params: z.strictObject({ ...one, after: z.string().max(100).nullable(), branch: z.string().min(1).optional() }), result: z.object({ commits: z.array(Commit), next: z.string().nullable() }) },
    /** Newest first. `isHere` is false for one that is only on the remote. */
    branches: { permission: 'git:read', params: z.strictObject(one), result: z.object({ branches: z.array(z.object({ name: z.string(), isHere: z.boolean(), isMerged: z.boolean(), at: z.number() })) }) },
    /** Refused when uncommitted changes are in the way; nothing is moved aside. A name as `branches` gives it: one that is only on the remote gets a branch here. */
    switchTo: { permission: null, params: z.strictObject({ ...one, branch: z.string().min(1), isNew: z.boolean() }), result: saved },
    /** Only one whose commits are somewhere else too. */
    removeBranch: { permission: null, params: z.strictObject({ ...one, branch: z.string().min(1) }), result: nothing },
    fetch: { permission: null, params: z.strictObject(one), result: nothing },
    /** Without `how` only when there is nothing to bring together; else it is refused with "diverged". When both changed the same lines it is refused with "conflict", and nothing changed. `leftOut` are commits of the user that a rebase left out, because the others have the same change: name them. */
    pull: { permission: null, params: z.strictObject({ ...one, how: z.enum(['merge', 'rebase']).nullable() }), result: saved.extend({ leftOut: z.array(KeptCommit).default([]) }) },
    /** Back to before what is not finished. Puffin keeps copies of the files that change, and of what was staged. `commits` are on no branch any more: say so, and that Puffin holds them for 14 days. Not for a bisect. */
    giveUp: { permission: null, params: z.strictObject(one), result: z.object({ commits: z.array(KeptCommit) }) },
    /** Contacts nobody. Null when there is nothing to send. Never with force. */
    planPush: { permission: null, params: z.strictObject(one), result: PushPlan.nullable() },
    push: { permission: null, params: z.strictObject({ ...one, planId: id, /** As with `openPulls`, for the messages of the commits. */ isMeant: z.boolean().optional() }), result: nothing },

    /**
     * What a message can be about, in these repositories: the open ones that changed last, or those with these words. A number or an address
     * finds that one too, also when it is closed. `problem` is of a repository that could not be asked; the others are there.
     */
    find: { permission: 'github:read', params: z.strictObject({ repositoryIds: z.array(id).min(1).max(20), text: z.string().max(300) }), result: z.object({ found: z.array(Findable), problem: Problem.nullable() }) },
    /**
     * From a link, or a number in this repository. A link of a repository that the user has no folder of is refused, and
     * nobody is asked. `among`: only of these repositories, such as those of the project.
     */
    read: { permission: 'github:read', params: z.strictObject({ repositoryId: id.nullable(), link: z.string().min(1), among: z.array(id).max(100).optional() }), result: z.object({
      source: Source,
      /** Null only from before Puffin refused what it knows no folder of. */
      repositoryId: id.nullable(),
      /** All that Puffin knows with this repository: it can be in more than one folder. */
      repositoryIds: z.array(id).optional(),
      /** Who opened it, and when. */
      author: Person, isMine: z.boolean(), at: z.number(),
      text: z.string(),
      /** By when each began, oldest first. */
      threads: z.array(Thread),
      /** How many older ones are not here. */
      notShown: z.object({ comments: z.number().int(), reviews: z.number().int(), threads: z.number().int() }),
    }) },
    /** The agent of the chat writes a title and text for each repository. A "pull-request" item follows. Only after Accept into a new branch. */
    draftPulls: { permission: null, params: z.strictObject({ ...item }), result: nothing },
    /**
     * The same as `draftPulls`, for any branch of the chat without an open pull request, one in each repository: all commits that it has now go in, against the `base` of the branch. An item "pull-request" follows in the last turn, with its
     * `commits`. Commits that come on the branch after that do not go along.
     */
    draftBranchPulls: { permission: null, params: z.strictObject({ chatId: id, places: z.array(z.strictObject({ repositoryId: id, branch: z.string().min(1) })).min(1) }), result: nothing },
    /**
     * Sends commits of a branch of the chat to the pull request that comes from it, after a click of the user on that. `commit` and `count` are those of `toPush` of
     * `loadBranches`, and `url` is the pull request as it was on screen. With `turnId` and `itemId`, from `toPush.result`, it is the commit that this result was accepted as.
     * Without them it is the last commit of `branch`, of whoever it is, and refused when that has another one by now. Never with force. Refused when the pull request is another one or not open any more, or when somebody pushed there since, or when it would send another number of commits.
     */
    pushToPull: { permission: null, params: z.strictObject({ chatId: id, turnId: id.optional(), itemId: id.optional(), /** Needed without a result. */ branch: z.string().min(1).optional(), repositoryId: id, url: z.string().min(1), commit: z.string().min(1), /** How many commits the user saw that go along: `toPush` of `loadBranches`. */ count: z.number().int().positive(), /** As with `openPulls`, for the messages of the commits. */ isMeant: z.boolean().optional() }), result: nothing },
    /** With the texts as the user left them. Sending it again opens only what is not open yet. */
    openPulls: { permission: null, params: z.strictObject({ ...item, drafts: z.array(z.strictObject({ repositoryId: id, title: z.string().trim().min(1), text: z.string(), isDraft: z.boolean() })).min(1), /** The user saw that something in it looks like a key ("has-key"), and means it. */ isMeant: z.boolean().optional() }), result: nothing },
    /**
     * A new chat in a copy of the pull request, which reads and changes nothing. A "review" item follows. While one is being written or
     * waits for the user, it gives the chat of that one, also when it is asked twice at once. After a newer commit it begins a new one,
     * and the one that was there is put away.
     */
    startReview: { permission: null, params: z.strictObject({ ...one, number: z.number().int(), projectId: id, ...agent }), result: z.object({ chatId: id }) },
    /** One review with these comments. It has to name all that is in the item, or nothing goes ("outdated"). "sent-otherwise" when an earlier try is on GitHub with other words. */
    postReview: {
      permission: null,
      /** "outdated" for an approval when there is a newer commit: the agent looks again by itself. */
      params: z.strictObject({ ...item, says: z.enum(['comment', 'approve', 'ask-changes']), /** The `commit` of the item. */ commit: z.string().nullable(), text: z.string(), /** Each comment of the item, and null for one that is left out. */ comments: z.array(z.strictObject({ id, text: z.string().trim().min(1).nullable() })), /** The user saw that something in it looks like a key ("has-key"), and means it. */ isMeant: z.boolean().optional() }),
      result: z.object({ url: z.string() }),
    },
    /** For the card of a "review" item: the change itself, when it is short and all of it can be seen. Reads only what is here, and asks nobody. */
    readChange: { permission: null, params: z.strictObject({ ...item }), result: WholeChange },
    /** The user does not want this "pull-request" or "review" item. What is on GitHub already stays there. */
    drop: { permission: null, params: z.strictObject({ ...item }), result: nothing },
    /** For a new watch the agent is needed. `comments`: of those that are there already, the ones to work on. */
    watch: {
      permission: null,
      params: z.strictObject({ ...one, number: z.number().int(), projectId: id, ...agent, mostRounds: z.number().int().min(1).max(20).default(5), limit: z.number().positive().nullable(), signature: z.string().max(200).nullable(), comments: z.array(id), /** False only after the user chose "by-itself" of `MEANS_THEN`. */ asksFirst: z.boolean().default(true), /** The files that the project copies along, such as `.env`, for when its tests need them. The agent can read what is in them. */ withLeftOut: z.boolean().optional() }),
      result: z.object({ chatId: id }),
    },
    /** At once. What is being sent is finished first, so that nothing is half. */
    endWatch: { permission: null, params: z.strictObject({ url: z.string() }), result: nothing },
    /**
     * For a "watch" item. `goOn` false leaves only what the card is about to the user: the agent goes on with what comes later, and
     * this comes back only when something changes in it. The agent stops with the whole pull request by `setPull` with "nothing". Only in
     * a chat with `byItself`, of a watch that the user began with `watch`, it ends that watch, but not on a card "ready": there
     * it leaves that round, and the watch goes on.
     * `also`: from now on this person counts, in all pull requests of the repository, or only in this one for such a watch. `open`: of what the card `asksFor`, or another file, folder or `localhost:5432`, what the tests and the agent may read from now on in this pull request.
     */
    answerWatch: { permission: null, params: z.strictObject({ ...item, goOn: z.boolean(), text: z.string().trim().min(1).nullable(), /** With `answers`, for a yes that `sendsRound`: the `commit` of the round. */ commit: z.string().nullable().optional(), /** Each answer of the round as the user left it, and null for one that does not go. When one is missing, or the round has others, nothing goes ("outdated"). With `text` the agent works again, and nothing is named. */ answers: z.array(z.strictObject({ commentId: id, text: z.string().trim().min(1).nullable() })).optional(), /** As with `openPulls`, for those answers. */ isMeant: z.boolean().optional(), /** For "left": do what they ask, keep it and say why, or the user answers there themselves. */ how: z.enum(['as-asked', 'keep', 'myself']).optional(), also: z.array(z.string()).default([]), open: z.array(z.string().trim().min(1)).max(50).optional() }), result: nothing },

    /** What is not named stays. Say `YES` first for "by-itself" and "post", with `NOT_TRIED`. Turning it off stops what agents do there; what is being sent is finished. */
    setPulls: { permission: null, params: z.strictObject({ ...one, isOn: z.boolean().optional(), own: Own.optional(), reviews: PullSettings.shape.reviews.unwrap().optional(), comments: PullSettings.shape.comments.unwrap().optional(), approve: PullSettings.shape.approve.unwrap().optional(), merge: PullSettings.shape.merge.unwrap().optional() }), result: nothing },
    /** What is safe to approve there. What is not named stays, and all of it counts for the past at once. Approving by itself goes back to "try". `people` null: again those whom the user approved. */
    setRules: { permission: null, params: z.strictObject({ ...one, lines: SafeRules.shape.lines.unwrap().optional(), kinds: SafeRules.shape.kinds.unwrap().optional(), people: SafeRules.shape.people.unwrap().optional(), paths: SafeRules.shape.paths.unwrap().optional(), perDay: SafeRules.shape.perDay.unwrap().optional() }), result: nothing },
    setPullsForAll: { permission: null, params: z.strictObject({ reviewer: PullsForAll.shape.reviewer.unwrap().optional(), leavesPart: z.boolean().optional(), signature: PullsForAll.shape.signature.unwrap().optional() }), result: nothing },
    /**
     * For one of the user's own. What is not named stays. `own` null goes back to that of the repository, and `agent` null to the agent
     * of its chat. Another agent works from the next round on, and one of `notWith` in the topic `watches` is refused.
     */
    setPull: { permission: null, params: z.strictObject({ url: z.string(), own: Own.nullable().optional(), agent: Chosen.nullable().optional() }), result: nothing },
    /** At once, in all projects, and also after a restart. What is being sent is finished. By hand all still works. After it everything is judged again. */
    pausePulls: { permission: null, params: z.strictObject({ isPaused: z.boolean() }), result: nothing },
    /** The answer to `before` of the pull request. No leaves them as they are; what is new in them counts. */
    takeBefore: { permission: null, params: z.strictObject({ url: z.string(), isYes: z.boolean() }), result: nothing },
    /** One of someone else, now, whatever the settings say. The user's own: `startReview`. */
    reviewPull: { permission: null, params: z.strictObject({ url: z.string() }), result: nothing },
    /** The click of the user. It names what `merge` of the pull request shows, with `over` its `stops` when there are any; anything else is refused with "outdated", and so is what GitHub does not allow. Also while everything is paused, and whatever the setting says. */
    mergePull: { permission: null, params: z.strictObject({ url: z.string(), commit: z.string(), base: z.string(), way: Way, over: z.array(MergeStop).optional(), /** As `setRemoves`, stored before the merge is sent. Absent: what was chosen stays. */ removes: z.boolean().optional() }), result: nothing },
    /**
     * Auto merge for this one of the user's own, after a click on that. To turn it on it names what `autoMerge` of the pull request shows, and
     * "outdated" when that is something else by now. To turn it off only `url` counts, and Puffin's is off at once, whatever GitHub says. The
     * call still fails, with a sentence for the user, when GitHub has auto merge on as well or cannot be asked: then it claims no more than
     * that Puffin stopped. Puffin does it also where the project says "ask" or "never", or has agents off.
     * `by` is one of `can` and `way` one of `ways`. Without `waitsFor` it waits for both, and `removes` is as with `mergePull`.
     * On one that is on by Puffin, calling it again changes the way and what it waits for.
     */
    setAutoMerge: { permission: null, params: z.strictObject({ url: z.string(), commit: z.string(), base: z.string(), way: Way, by: AutoMerge.shape.by, isOn: z.boolean(), waitsFor: AutoMerge.shape.waitsFor.refine(({ approval, checks }) => approval || checks, 'It has to wait for an approval, for the checks, or for both.').optional(), removes: z.boolean().optional() }), result: nothing },
    /** Whether the branch of this open pull request of the user is removed after it is merged, whoever merges it. Refused with `not` of `after`. */
    setRemoves: { permission: null, params: z.strictObject({ url: z.string(), removes: z.boolean() }), result: nothing },
    /**
     * The click "delete the branch", for one of the user's own that is merged: removes the `sides` that the button named, as far as that is safe. What stays, and why, is in `endedPulls`.
     * Also while everything is paused. Commits that the default branch does not have are kept under a ref of Puffin.
     */
    removeMerged: { permission: null, params: z.strictObject({ url: z.string(), sides: z.array(z.enum(['here', 'there'])).min(1) }), result: nothing },
    /** The click "ready for review" on a draft of the user. `commit` is the one that they saw. */
    readyPull: { permission: null, params: z.strictObject({ url: z.string(), commit: z.string() }), result: nothing },
    /** The click "update branch": GitHub merges the newest of the base branch into it. Refused when `commit` is not its newest one any more. */
    updatePull: { permission: null, params: z.strictObject({ url: z.string(), commit: z.string() }), result: nothing },
    /** The click "look again": GitHub is asked now about all pull requests, and anew about how this one stands. */
    refreshPull: { permission: null, params: z.strictObject({ url: z.string() }), result: nothing },
    /** "Not this one". It is quiet until something changes in it, and auto merge by Puffin goes off. */
    leaveMerge: { permission: null, params: z.strictObject({ url: z.string(), commit: z.string() }), result: nothing },
    /** In the user's own words and name. `sendId` is one of the window, the same when it is tried again: then Puffin first looks whether it is there. The agent leaves this thread alone after it. */
    reply: { permission: null, params: z.strictObject({ url: z.string(), threadId: id, sendId: z.string().regex(/^[\w-]{8,64}$/), text: z.string().trim().min(1).max(60_000), /** The user saw that something in it looks like a key ("has-key"), and means it. */ isMeant: z.boolean().optional() }), result: z.object({ url: z.string() }) },
    /** Marks a thread as solved, or opens it again. */
    solve: { permission: null, params: z.strictObject({ url: z.string(), threadId: id, isSolved: z.boolean() }), result: nothing },
  },
  topics: {
    /** Of all repositories that the user trusts. Those with agents on are looked at each minute, the others while this is on the screen. */
    allPulls: {
      permission: 'github:read',
      params: z.strictObject({}),
      value: z.object({ isPaused: z.boolean(), forAll: PullsForAll, places: z.array(PullPlace), /** Newest first in each group. */ pulls: z.array(AnyPull) }),
    },
    /** The pull requests of the user from this chat that are merged or closed, the newest first. */
    endedPulls: { permission: 'github:read', params: z.strictObject({ chatId: id }), value: z.object({ pulls: z.array(EndedPull) }) },
    /** What Puffin would have approved there by the rules, and what the user did with it on GitHub. It approves nothing. */
    trial: { permission: null, params: z.strictObject(one), value: TrialValue },
    /** Again at every change, also one from a terminal. */
    state: { permission: 'git:read', params: z.strictObject(one), value: GitState },
    /** Whether `gh` is there and signed in, for the address of this repository. `login` is null when it is not. */
    account: { permission: 'github:read', params: z.strictObject(one), value: z.object({ repository: z.string().nullable(), login: z.string().nullable(), /** Its address is one of GitHub, also when `gh` cannot say more. */ isOnGitHub: z.boolean(), problem: Problem.nullable() }) },
    /** Looks once when it starts, and every two minutes while it is on the screen. */
    issues: { permission: 'github:read', params: z.strictObject({ ...one, text: z.string() }), value: z.object({ issues: z.array(Issue), problem: Problem.nullable() }) },
    pulls: { permission: 'github:read', params: z.strictObject(one), value: z.object({ pulls: z.array(PullRequest), problem: Problem.nullable() }) },
    /** Of all repositories. */
    watches: {
      permission: 'github:read',
      params: z.strictObject({}),
      value: z.object({
        watches: z.array(Watch),
        /** Say these before the user switches one on: what Puffin then does by itself, and that it needs the sandbox. */
        means: z.array(z.string()),
        /** The agents that cannot do it, and why. */
        notWith: z.array(z.object({ agentId: id, reason: z.string() })),
      }),
    },
  },
});
