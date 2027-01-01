import { z } from 'zod';
import { Problem } from './problem.ts';
import { Strength, WithSpecialists } from './specialists.ts';

// Stored records are read back through these schemas. A field that is added later
// needs a default, so that what is already stored keeps loading.

const id = z.string().min(1);
const time = z.number(); // milliseconds since 1970

/**
 * Something in a folder that can run commands on this computer once the folder is trusted,
 * or a setting that Puffin leaves out for safety.
 * Names come from the folder, so show them as plain text.
 */
export const Brought = z.object({
  kind: z.enum([
    'mcp-server', // starts with the agent, and gives it tools; named with the program or address behind it
    'allow-rule', // lets the agent do something without a question
    'claude-settings', // a settings file for Claude Code, which can hold hooks
    'codex-settings',
    'antigravity-settings', // a file from which Antigravity starts hooks, MCP servers, plugins or agents by itself
    'git-hook',
    'git-filter',
    'git-fsmonitor',
    'git-program', // another git setting that names a program
    'ignored-setting', // in the settings of the folder for an agent, but only the user may set it, so Puffin never uses it
  ]),
  /** A file, or the name of a git setting. */
  name: z.string(),
  /** Changes when it changes. Only for sending back in trustRepository. */
  version: z.string(),
});
export type Brought = z.infer<typeof Brought>;

/** A network address that agents in this repository may reach without a question. */
export const AllowedAddress = z.object({ address: z.string(), allowedAt: time });
export type AllowedAddress = z.infer<typeof AllowedAddress>;

/** What an agent may do in this repository without a question, because the user said "always" to an approval. */
export const AllowedAction = z.object({
  id,
  agentId: id,
  /** In words, as the approval said it. */
  rule: z.string(),
  /** As the agent itself writes them. */
  rules: z.array(z.string()),
  allowedAt: time,
  /** It only counts in this chat, while that is in Auto with Puffin's safeguards (`forChat`). `rule` says so. */
  chatId: id.optional(),
});
export type AllowedAction = z.infer<typeof AllowedAction>;

/**
 * A folder that agents work in. Usually a git repository, or a part of one; without git there are no
 * checkpoints and no Accept. One can be in several projects, and in a chat without being in its project.
 * Trust, settings, rules and the sandbox belong to it alone: they never count for another one.
 */
export const Repository = z.object({
  id,
  /** The name of the folder. Two can have the same; `folder` tells them apart. */
  name: z.string(),
  folder: z.string(),
  /** Null until the user trusts the folder, and again when its Claude settings change. Until then nothing runs in it. */
  trustedAt: time.nullable().default(null),
  /** What the folder brings along, for the question whether to trust it. */
  brings: z.array(Brought).default([]),
  /** Why turns here have no checkpoint. Null when they do. */
  noCheckpoints: Problem.nullable().default(null),
  /**
   * Why chats work in the folder itself, without Accept. Null when each gets its own copy. Such a
   * folder can only be alone in a project or a chat, not beside others.
   */
  noWorktrees: Problem.nullable().default(null),
  /** Show these with the repository, each with a way to take it back (forgetAddress). */
  addresses: z.array(AllowedAddress).default([]),
  /** Show these too, each with a way to take it back (forgetAllowed). */
  allowed: z.array(AllowedAction).default([]),
  /**
   * Whether commands of agents run in a sandbox, from the next turn on. Without it they can do what
   * they can do in the user's own terminal. Only with it is there a question for each network address.
   * An agent has one sandbox, so in a chat with several repositories it is on when one of them wants it.
   */
  sandbox: z.boolean().default(false),
  /** Run once in each new copy, such as `npm ci`. The user writes it, so it is not asked. */
  setup: z.string().nullable().default(null),
  /** Run after each turn that changed something here. The result shows how it went. */
  test: z.string().nullable().default(null),
  /** Files that git ignores and that each new copy needs, such as `.env`. Paths from the folder. */
  copies: z.array(z.string()).default([]),
});
export type Repository = z.infer<typeof Repository>;

/** "read": nothing in it may change. The agent still gets a copy of its own, so that paths between copies work. */
export const Access = z.enum(['change', 'read']);
export type Access = z.infer<typeof Access>;

export const ProjectRepository = z.object({ repositoryId: id, access: Access });
export type ProjectRepository = z.infer<typeof ProjectRepository>;

/** What new chats start with. */
export const Project = z.object({
  id,
  name: z.string(),
  createdAt: time,
  /** At least one. The agent starts in the first, and pushes go in this order. */
  repositories: z.array(ProjectRepository).min(1),
  /** How the repositories fit together, in the user's words. Every agent in this project gets it. */
  notes: z.string().nullable().default(null),
  /** It is a plugin that is being made here, with this id. Its chats have the preview and “Review and install”. */
  studio: z.string().nullable().default(null),
  /** When the user removed it. Windows never see removed projects. */
  removedAt: time.nullable().optional(),
});
export type Project = z.infer<typeof Project>;

/** How long a removed project can come back with its chats, in milliseconds. */
export const KEEP_WITH_PROJECT = 14 * 24 * 60 * 60 * 1000;

/** Something on GitHub that a chat or message is about. */
export const Source = z.object({
  kind: z.enum(['issue', 'pull-request']),
  url: z.string(),
  /** As `owner/name`. */
  repository: z.string(),
  number: z.number().int(),
  /** Written by someone else, so show it as plain text. */
  title: z.string(),
});
export type Source = z.infer<typeof Source>;

/** With one message. */
export const MOST_LINKS = 10;
/** All that a message is about, when that is more than one: then `source` is the first of them. */
const sources = z.array(Source).min(1).max(MOST_LINKS).optional();
export const sourcesOf = ({ source, sources }: { source?: Source | undefined; sources?: Source[] | undefined }): Source[] => sources ?? (source ? [source] : []);
/** As a message carries them: each once. */
export function withSources(all: Source[]): { source?: Source; sources?: Source[] } {
  const each = [...new Map(all.map((one) => [one.url, one])).values()];
  return each.length ? { source: each[0]!, ...(each.length > 1 && { sources: each }) } : {};
}

/**
 * An element that the user pointed at in the browser. All of it but `source` is what the page says, so show it as
 * plain text; the agent gets it as words of others. What was typed in fields is never in it.
 */
export const Pointed = z.object({
  /** Without its query. */
  address: z.string().max(2000),
  title: z.string().max(300),
  window: z.object({ width: z.number(), height: z.number() }),
  role: z.string().max(100),
  /** As a screen reader says it. */
  name: z.string().max(300),
  tag: z.string().max(100),
  selector: z.string().max(600),
  text: z.string().max(500),
  /** The start of it. */
  html: z.string().max(1000),
  size: z.object({ width: z.number(), height: z.number() }),
  color: z.string().max(100),
  background: z.string().max(100),
  font: z.string().max(200),
  component: z.string().max(200).nullable(),
  /** A file that is there. The plugin `browser` finds it with `whereIs`. */
  source: z.object({ repositoryId: id, /** In that repository. */ path: z.string().min(1).max(2000), line: z.number().int() }).nullable(),
  /** With some room around it. Null when there is none. A `data:` address on the way to the engine; what comes from there has an id for `loadPicture`, and can be sent again with it. */
  picture: z.string().max(600_000).regex(/^(data:image\/jpeg;base64,[A-Za-z0-9+/=]+|[0-9a-f-]{36})$/).nullable(),
});
export type Pointed = z.infer<typeof Pointed>;

/**
 * A file that the user gave to the agent with a message. Puffin keeps a copy of it with the chat, never in the project.
 * Its name and all that is in it can come from others: show it as plain text, and never open an SVG or a page in the window.
 */
export const Attachment = z.object({
  id,
  /** Without a folder, and without characters that cannot be seen. */
  name: z.string(),
  /** An "image" can be shown with `loadFile`, also one that the window cannot read itself, such as HEIC. An SVG is a "file". */
  kind: z.enum(['image', 'video', 'file']),
  /** By what is in it and not by its name, such as `application/pdf`. */
  type: z.string(),
  bytes: z.number().int(),
  /** Of an image. */
  width: z.number().int().optional(),
  height: z.number().int().optional(),
  /** Of a video, once `addStills` said it. */
  seconds: z.number().optional(),
  hasSound: z.boolean().optional(),
  /** How many pictures Puffin has of the video. */
  stills: z.number().int().optional(),
  /** Of a PDF: whether there is text in it. Without, its pages are pictures, or it is locked. */
  hasText: z.boolean().optional(),
  /** How many characters of text. */
  letters: z.number().int().optional(),
  /** How many pages it has. Not there when Puffin could not open it. */
  pages: z.number().int().optional(),
  /** What the agent gets of it, in words, when that is less than all: "Claude sees 12 pictures from this video, without sound." Show it at the file. There once the agent has the message. */
  about: z.string().optional(),
});
export type Attachment = z.infer<typeof Attachment>;
export const MOST_FILES = 10;
const files = z.array(Attachment).max(MOST_FILES).optional();

/**
 * What this message of the user is about: an open question that they answer with it, or something that they kept in view
 * and reply to. Show `text` above their words. The engine makes it: the window never writes a message for an answer itself.
 */
export const RepliesTo = z.object({ itemId: id, text: z.string() });
export type RepliesTo = z.infer<typeof RepliesTo>;

/** What the user keeps above the reply box of a chat until they reply to it or take it away. A note of their own: no agent knows of it, and it counts nowhere. */
export const KeptInView = z.object({ itemId: id, /** What the user selected, or a sentence of that message. */ text: z.string().trim().min(1).max(500), keptAt: time });
export type KeptInView = z.infer<typeof KeptInView>;
export const MOST_IN_VIEW = 20;

/** A message the user sent while the agent was working, and that the agent does not have yet. */
export const WaitingMessage = z.object({
  id,
  /** Can be empty when there are files. */
  text: z.string(),
  createdAt: time,
  source: Source.optional(),
  sources,
  pointed: Pointed.optional(),
  files,
  repliesTo: RepliesTo.optional(),
  /** A button of a plugin wrote this, not the user. It stays so while it waits. */
  byPuffin: z.boolean().optional(),
});
export type WaitingMessage = z.infer<typeof WaitingMessage>;

export const Usage = z.object({
  /** All tokens the model read, including the cached ones. */
  inputTokens: z.number(),
  /** The part of the input that came from the cache, which costs much less. */
  cachedTokens: z.number(),
  outputTokens: z.number(),
  /** An estimate, because a subscription is not billed per call. Null when no price is known. */
  dollars: z.number().nullable(),
});
export type Usage = z.infer<typeof Usage>;

/** The chat's own copy of a repository, on a branch of its own. Agents never touch the user's folder. The copies of a chat lie beside each other. */
export const Worktree = z.object({
  /** Where the agent works. */
  folder: z.string(),
  /** The top of the copy. Another folder than `folder` when the project is only a part of its repository. */
  top: z.string(),
  branch: z.string(),
  /** The branch that Accept brings the work into. Null when the repository was on no branch. */
  target: z.string().nullable(),
  /** How many files of the user had changes that were not committed, so that the agent does not have them. Say this once. */
  uncommitted: z.number().int(),
  /**
   * What the user's folder has and git leaves out of a copy, such as `.env`, `node_modules/` or the
   * content of a submodule. Paths from the folder. Say this once too, and offer `repository.copies` and
   * `repository.setup`: those count for the next chat.
   */
  missing: z.array(z.string()).default([]),
  /**
   * Commits that the agent made in the copy and that are neither in the result nor in a branch of the
   * user: by `name`, such as `feature`, `tag v2` or `stash`. Say it before the chat is removed. Puffin
   * keeps them in the user's repository, also after that, and `git branch feature <ref>` brings one back.
   */
  kept: z.array(z.object({ name: z.string(), ref: z.string() })).default([]),
  /** By which the engine knows that the folder at `top` is still the one it made. Not for the window. */
  identity: z.string().default(''),
  /** False until the setup command has worked. */
  isReady: z.boolean(),
});
export type Worktree = z.infer<typeof Worktree>;

export const KeptCommit = z.object({ id, title: z.string() });
export type KeptCommit = z.infer<typeof KeptCommit>;

/**
 * Something that Puffin took away or replaced. It deletes nothing of the user at once: it moves to a
 * place of its own on the same disk, and stays there for 14 days on which Puffin runs. Days on which
 * the computer or Puffin is off do not count, so that someone who was away still finds it.
 */
export const Kept = z.object({
  id,
  kind: z.enum([
    'replaced', // files in the user's own folder that an Accept replaced
    'replaced-by-git', // the same, by a discard, a pull or another branch in the Git view
    'removed-chat', // the copy that a removed chat worked in
    'unused-copy', // the copy of a chat that lay still; the chat makes a new one with the same work in it
    'brought-back', // files changed by hand in a copy, which Bring back or undoing a rewind replaced
    'repository', // the .git of a copy that an agent broke
    'removed-file', // a file or folder that the user removed in Puffin
    'other',
  ]),
  /** The chat it belonged to. */
  chatTitle: z.string().nullable(),
  /** The folder where it was. */
  from: z.string(),
  keptAt: z.number(),
  /** How many more days on which Puffin runs it stays. Say that, and no date. Null when it stays, because Puffin is not certain that it made it. */
  daysLeft: z.number().int().nullable(),
  /** The earliest moment on which it can be deleted: when Puffin runs every day from now on. Null as `daysLeft`. */
  until: z.number().nullable(),
  /** The folder where it is now. */
  place: z.string(),
  /** For "replaced", "replaced-by-git" and "brought-back": which files, seen from `from` and from `place`. When some were only staged, they are in `old` and in `staged` below `place`. At most 200; `fileCount` counts all. */
  files: z.array(z.string()),
  fileCount: z.number().int(),
  /** Commits that were on no branch any more, newest first. `git branch <name> <id>` brings them back. */
  commits: z.array(KeptCommit).default([]),
  /** Folders such as `node_modules/` that did not stay as a whole: what the setup command made there and nobody changed is left out. */
  leftOut: z.array(z.string()),
  /** In bytes. Deleting it can free less, because files are shared with others as long as they are the same. */
  size: z.number(),
});
export type Kept = z.infer<typeof Kept>;

/** What an agent left running in its chat, such as a development server. It goes on after the turn, until the user stops it or the chat or its copy goes. */
export const Program = z.object({
  id,
  chatId: id,
  /** As it was started, for example `npm run dev`. What looks like a password in it is hidden. */
  command: z.string(),
  startedAt: z.number(),
  /** On which it listens on this computer, lowest first, together with what it started itself. Empty when it listens on none, or not yet. The page is `http://localhost:<port>`. */
  ports: z.array(z.number()),
});
export type Program = z.infer<typeof Program>;

/** The disk is getting full while things are kept. Puffin never empties early by itself, so ask the user. In bytes. */
export const LowRoom = z.object({ free: z.number(), /** At most this much comes free. */ kept: z.number() });
export type LowRoom = z.infer<typeof LowRoom>;

export const ChatBranch = z.object({
  name: z.string(),
  /** The branch that it began on, and that its pull request goes into. Null when that is not known. */
  base: z.string().nullable(),
  /** Its last commit, as Puffin saw it last: the first line, and when it was made. It stays when the branch is gone. */
  last: z.object({ title: z.string(), at: time }).optional(),
  /** It is not on this computer any more. */
  isGone: z.boolean().optional(),
  /** Without a pull request that Puffin knows: git says that the default branch has all of it. It takes no more work, as after a merge on GitHub. */
  isMerged: z.boolean().optional(),
  /** Only for the engine: the first commit that Accept made on it. */
  first: z.string().optional(),
  /** Only for the engine: the chat began on this pull request, so its branch need not be on this computer. */
  onPull: z.object({ number: z.number().int(), remote: z.string() }).optional(),
  /**
   * The pull request that was opened from it, as Puffin saw it last, at `seenAt`: open without `endedAt`, and else merged with `wasMerged`, or closed. `endedAt` is
   * when Puffin first saw that. Without `seenAt` nobody looked since it was opened. What was merged stays so. While nothing changes, `seenAt` can be five minutes behind.
   */
  pull: z.object({ number: z.number().int(), url: z.string(), seenAt: time.optional(), endedAt: time.optional(), wasMerged: z.boolean().optional() }).optional(),
});
export type ChatBranch = z.infer<typeof ChatBranch>;

export const ChatRepository = ProjectRepository.extend({
  /**
   * Its copy holds this commit of someone else, such as of a pull request, and not the work of the user.
   * `base` is where that work began. Nothing of the project starts in it: no setup command, settings or hooks.
   */
  ofOthers: z.object({
    commit: z.string(),
    base: z.string(),
    /** What the default branch says about how its code should be, as it was at this `commit`: the paths there, and those that the work of the others changes. */
    rules: z.object({ branch: z.string(), commit: z.string(), paths: z.array(z.string()), changed: z.array(z.string()) }).optional(),
  }).optional(),
  /**
   * Its copy begins on the newest commit of this pull request of the user, and Accept brings the work into
   * their branch of that name. Others can have pushed there, so the hooks, allow rules and MCP servers of the
   * project stay off in it, and the setup runs before those commits come in. `isPlaced`: the copy has them.
   */
  onPull: z.object({ number: z.number().int(), remote: z.string(), branch: z.string(), isPlaced: z.boolean() }).optional(),
  /** Null until the first turn with this repository has made the copy, and always when `chat.worksInFolder`. */
  worktree: Worktree.nullable(),
  /** Only for the engine. The copy was put on this commit of the remote, which the branch of the user did not have then. Others can have pushed it, so the same stays off as with `onPull`, for as long as the chat is there. */
  onRemote: z.string().optional(),
  /** Only for the engine. Nothing stays off because of `onRemote`: it is the default branch, from where the user's own `git pull` gets it, and the copy never had anything else of others. Without it, that is not certain. */
  isAsPulled: z.boolean().optional(),
  /** The branches that belong to this chat, the oldest first: those that Accept made, and that of the pull request that it began on. One that is merged or gone stays here. The engine keeps them up to date while a window is open, so a list of chats needs nothing else. The chat stands on one branch at a time: `worktree.target`. `loadBranches` says how they are now. */
  branches: z.array(ChatBranch).optional(),
});
export type ChatRepository = z.infer<typeof ChatRepository>;

/**
 * How much the workers of a team ask, whatever their agent calls it: the `kind` of a mode. Not "plan".
 * "auto", "guarded" and "full" only when the user chose them by name, never because of the mode of the lead.
 */
export const WorkerMode = z.enum(['ask', 'edits', 'auto', 'guarded', 'full']);
export type WorkerMode = z.infer<typeof WorkerMode>;

/** For a chat with a team: how the team is doing. The tasks are records of their own. */
export const Team = z.object({
  /** The item "team" with which it began. */
  itemId: id,
  /** "stopped": by the user, at the limit, by a crash, or because it got no further. continueChat goes on. "done": every task is in the work of this chat, or was dropped. */
  state: z.enum(['working', 'stopped', 'done']),
  /** Why it stopped by itself. Null when the user stopped it. */
  problem: Problem.nullable(),
  /** When it stopped last. Not known of what an older version stopped. */
  stoppedAt: time.optional(),
  /** How many messages the agents wrote to each other. */
  messages: z.number().int(),
  /** Repositories of which the tests failed at the last check, and just as much without the task that was checked. So they hold no task back. Say so. */
  testsFailAlready: z.array(id).optional(),
  /** Of those, where the tests said something else with a task than without it, also after its worker had looked at that. "The tests failed before, and maybe in a new way." */
  testsMayFailAnew: z.array(id).optional(),
});
export type Team = z.infer<typeof Team>;

export const Chat = z.object({
  id,
  projectId: id,
  title: z.string(),
  agentId: id,
  /** Used from the next turn on. */
  modelId: id,
  /** Null when the model has no choice of effort, or when the agent uses its own default. */
  effortId: id.nullable(),
  /** How much the agent asks: one of its modes. Null when the agent has none. Can change during a turn, also by the agent itself. */
  modeId: id.nullable().default('edits'),
  createdAt: time,
  /** When the user last sent something. */
  updatedAt: time,
  /**
   * In the order they were sent. They become text items when the agent gets them: during the turn
   * if it can, or else as a new turn after it. When a turn is stopped or fails they stay here
   * until the user sends something, continues, or asks to send them.
   */
  waiting: z.array(WaitingMessage).default([]),
  /**
   * Its own list, so a chat can have another mix than its project, and keeps it when the project
   * changes. The agent starts in the first.
   */
  repositories: z.array(ChatRepository).min(1),
  /**
   * True when the agent works in the folder itself: a chat from before there were copies, or one in a
   * repository with `noWorktrees`. It has one repository, and no Accept, Throw away or Rewind.
   */
  worksInFolder: z.boolean(),
  /**
   * Puffin lets the agent work here by itself, such as on the comments of a pull request that it watches.
   * The user can read along and stop it, but not write, change its mode, accept or rewind. The agent is
   * always in the sandbox, and what would ask is refused. Results are "shown".
   */
  byItself: z
    .object({
      /** The files that git ignores and the user listed are in its copy too, such as `.env`. */
      withLeftOut: z.boolean(),
      /** What the user opened for it: files and folders, which it can only read, and ports of this computer for the tests, such as `localhost:5432`. */
      open: z.array(z.string()).optional(),
    })
    .optional(),
  /**
   * An agent works or reads here for a pull request, and Puffin began it. Never in the list of chats: it opens from the
   * pull request. "round": it works on what came in, for the chat that `chatId` names. "review": it read one of someone else.
   */
  forPull: z.object({ url: z.string(), does: z.enum(['round', 'review']), chatId: id.nullable() }).optional(),
  /** The schedule that started it, as it was called then. The chat stays when the schedule is removed. */
  schedule: z.object({ id, name: z.string() }).optional(),
  /** Where the agent stops and the user is asked, in dollars. Null is no limit. Only counts for models with a price. */
  limit: z.number().positive().nullable().default(null),
  /** What the finished turns used together, also those that were rewound. `usedBy` adds the turn that is going on. */
  used: Usage.nullable().default(null),
  /** The turn that ended without the user having seen how, with `seeChat`. It only counts while that is the last one. Not for what nobody waits for, such as a scheduled run that went well. */
  unread: id.optional(),
  /**
   * The user chose that this turn, which ended at the limit of its agent, goes on by itself: from that time on, or "with" another
   * agent as soon as it is its turn. A few of them work at a time. It only counts while that turn is the last one.
   */
  goesOn: z.object({ turnId: id, at: time, with: z.object({ agentId: id, modelId: id, effortId: id.nullable() }).optional() }).optional(),
  /** Other agents worked in this chat, up to and with `turn`. */
  tookOver: z
    .object({
      turn: z.number().int(),
      /** Up to this turn the agent of now has it in its own memory: more than 0 when the user came back to it. */
      knows: z.number().int(),
      /** Those agents, the last one at the end. `turn` is the last one of which it knows. `returnToAgent` goes back to one of them. */
      before: z.array(z.object({ agentId: id, name: z.string(), modelId: id, effortId: id.nullable(), turn: z.number().int() })),
    })
    .optional(),
  /** What the user keeps in view, the oldest first. */
  inView: z.array(KeptInView).optional(),
  /** When the user rewound it. Until the next message, undoRewind brings back what was taken away. */
  rewoundAt: time.nullable().default(null),
  /** The branches of the copies before that rewind, for when it is undone. Only for the engine. */
  rewoundTargets: z.array(z.object({ repositoryId: id, branch: z.string().nullable() })).optional(),
  /** When the user removed it. Windows never see removed chats. */
  removedAt: time.nullable().default(null),
  /** It was not removed by itself but with its project, so it stays longer and comes back with that. */
  wentWithProject: z.boolean().optional(),
  /** When its agent asks specialists. Not there in a chat from before that choice: use `withSpecialistsOf`. */
  withSpecialists: WithSpecialists.optional(),
  /**
   * With "By itself": how much the workers ask of a team that starts without a card. Not there when the user
   * did not choose it: then "ask" when this chat is in Ask, else "edits". Gone when the chat leaves "By itself".
   */
  workersMode: WorkerMode.optional(),
  /** Its last team, since the user approved it or it began by itself. The agent of this chat is the lead. */
  team: Team.optional(),
  /**
   * This is a worker in the team of another chat, or a specialist that looks at something for it, and never in the list of chats. The user can read along,
   * stop it and go on with it (stopTurn, continueChat), but not write to it, and it has no result.
   */
  lead: z
    .object({
      chatId: id,
      /** The team, as in `chat.team.itemId` of the lead. A chat can have had one before. Of who only ever looked: the item "look" with which that began. */
      itemId: id,
      /** What it is called in the team, such as "Backend" or "Frontend 2". Unique there. */
      name: z.string(),
      /** The specialist that it is. `loadInstructions` has the words with which it began. The specialist can be changed or gone since. */
      specialistId: id.optional(),
      /** It can only read. */
      isReviewer: z.boolean(),
      /** The task that it is at. It does one at a time. */
      taskId: id.nullable(),
      /** Of its turns that ended. "idle": those without a changed file, without something handed in, and without a question asked or answered. */
      turns: z.object({ all: z.number().int(), idle: z.number().int() }).optional(),
    })
    .optional(),
});
export type Chat = z.infer<typeof Chat>;

/** One message of the user and everything the agent does with it. */
export const Turn = z.object({
  id,
  chatId: id,
  /** Rises within the chat. A number is missing where turns were rewound. */
  number: z.number().int(),
  state: z.enum(['working', 'done', 'stopped', 'failed']),
  /** Who stopped it. "engine" means Puffin's engine itself went down during the turn, "limit" that the chat's limit was reached. */
  stoppedBy: z.enum(['user', 'engine', 'limit']).nullable(),
  /** Why it failed. Also with a stopped one, when Puffin could not look at what it changed. */
  problem: Problem.nullable(),
  /** Puffin did not see yet what it changed in the copies, so no result has that. */
  isUnseen: z.boolean().optional(),
  startedAt: time,
  endedAt: time.nullable(),
  /**
   * "watch": comments on a pull request that the user lets Puffin watch, and not a message of the user.
   * "puffin": something that the user asked with a button, in the words of Puffin.
   * "team": a task or messages of other agents in a team, so the first text is not from the user.
   */
  startedBy: z.enum(['user', 'watch', 'puffin', 'team']).optional(),
  /**
   * It began without a message, with Continue: the turn that was stopped or failed and that it goes on with. After one
   * Continue on another, the first of them, which has the words of the user. Not there on turns from before Puffin wrote it down.
   */
  continues: id.optional(),
  /**
   * The user does not want to go on with this turn, which was stopped or failed (`dismissContinue`). Kept with the turn,
   * so that it also holds when a rewind makes it the newest one again. Another that stops later is offered.
   */
  continueDismissed: z.boolean().optional(),
  /** The code as it was before this turn. */
  checkpointId: id.nullable(),
  /**
   * What the checkpoint may not hold: changes inside submodules, files that kept changing while it
   * was made, or which part was staged, because of a merge conflict.
   */
  checkpointGaps: z.array(z.object({ repositoryId: id, what: z.enum(['submodules', 'changing-files', 'staged']) })).default([]),
  /** The branch of each copy when this turn began, so that a rewind goes back to that too. Not there on turns from before Puffin wrote it down. */
  targets: z.array(z.object({ repositoryId: id, branch: z.string().nullable() })).optional(),
  /** What this turn itself used. Grows during the turn, if the agent reports it. Null until it does. */
  usage: Usage.nullable().default(null),
  /**
   * The names of the models that worked in this turn, the first one first. An agent can use others than
   * the one in `chat.modelId`: Claude Code plans with Sonnet when Haiku is chosen, and helper agents can have
   * their own. Empty when the agent does not say.
   */
  models: z.array(z.string()).default([]),
  /** The model that was chosen for this turn, by its name in `models`. Null when the agent does not say. */
  chosenModel: z.string().nullable().default(null),
  /** When it was rewound. Windows never see rewound turns, nor what is in them. */
  removedAt: time.nullable().default(null),
});
export type Turn = z.infer<typeof Turn>;

const itemBase = {
  id,
  chatId: id,
  turnId: id,
  /** The place in the chat; items are shown in this order. */
  number: z.number().int(),
  createdAt: time,
};

/** Something the user has to answer. It expires when its turn ends without an answer. */
const askState = z.enum(['open', 'answered', 'expired']);

export const TextItem = z.object({
  ...itemBase,
  kind: z.literal('text'),
  from: z.enum(['user', 'agent']),
  /** Markdown when it is from the agent. Can be empty when there are files. */
  text: z.string(),
  /** A turn of a team began with it: the words of Puffin and of other agents, never of the user, whatever `from` says. */
  byTeam: z.boolean().optional(),
  /** Puffin gave its text to the agent with this message, as something that others wrote. */
  source: Source.optional(),
  sources,
  pointed: Pointed.optional(),
  files,
  repliesTo: RepliesTo.optional(),
});
export type TextItem = z.infer<typeof TextItem>;

export const StepItem = z.object({
  ...itemBase,
  kind: z.literal('step'),
  action: z.enum(['read', 'edit', 'command', 'search', 'web', 'other']),
  title: z.string(),
  /** The command, file or search it is about. */
  detail: z.string().nullable(),
  /** What the agent itself says about it. Not checked, so show it as the agent's words. */
  note: z.string().nullable().default(null),
  /** What Puffin itself says about it. */
  about: z.string().optional(),
  output: z.string().nullable(),
  /** What the page in the browser looked like after it, small: an id for `loadPicture`. */
  picture: z.string().optional(),
  /** The name of the helper agent that does this step. Null for the agent of the chat itself. */
  helper: z.string().nullable().default(null),
  state: z.enum(['working', 'done', 'failed', 'stopped']),
});
export type StepItem = z.infer<typeof StepItem>;

export const QuestionItem = z.object({
  ...itemBase,
  kind: z.literal('question'),
  question: z.string(),
  options: z.array(z.object({ label: z.string(), description: z.string().nullable() })),
  /** More than one option may be chosen. */
  multiple: z.boolean(),
  /**
   * What the agent does until there is an answer, as a sentence: "I keep them for 30 days." With it the agent does not
   * wait: the question stays open after its turn, a stop and a restart. Without it the agent stands still until the
   * answer, and the question expires with its turn.
   */
  meanwhile: z.string().optional(),
  /** "answered" also for "Fine as it is". "expired" when nobody needs an answer any more; `settled` says why, for one with `meanwhile`. */
  state: askState,
  answer: z.object({ choices: z.array(z.string()), text: z.string().nullable() }).nullable(),
  /**
   * How one with `meanwhile` ended. Only read it when the question is not open: after going back, an open one can still have it. "answered": `answer` has it. "fine": the user leaves it as it is. "taken-back": by
   * the agent, and `why` is its reason. "accepted" and "thrown-away": with the result of the chat.
   */
  settled: z.object({ how: z.enum(['answered', 'fine', 'taken-back', 'accepted', 'thrown-away']), why: z.string().nullable(), at: time }).optional(),
});
export type QuestionItem = z.infer<typeof QuestionItem>;

export const ApprovalItem = z.object({
  ...itemBase,
  kind: z.literal('approval'),
  title: z.string(),
  /** Exactly what will happen, with everything that changes it. Always show all of it. */
  detail: z.string(),
  /** What the agent itself says about it. Not checked, so show it as the agent's words. */
  note: z.string().nullable().default(null),
  reason: z.string().nullable(),
  /** The name of the helper agent that wants this. Null for the agent of the chat itself. */
  helper: z.string().nullable().default(null),
  /**
   * The network address this is about. Then there is a third answer beside yes and no: allow it for
   * this project (`forProject`). `reason` says what each yes means. Null for every other approval.
   */
  address: z.string().nullable().default(null),
  /** Where it happens. A yes for the project is kept with this repository. Null when it is from before there were several. */
  repositoryId: id.nullable().default(null),
  /**
   * What a yes for the project would allow from now on, in words. Then there is a third answer too: the
   * same `forProject`. Show this text with it. Null when there is no such answer, as for a push.
   */
  always: z.string().nullable().default(null),
  state: askState,
  allowed: z.boolean().nullable(),
  /** True when the yes was for the project, and not only for this turn. */
  forProject: z.boolean().default(false),
  /** In Auto this would not be asked: the check of the agent judges it. Then there is one more answer in the chat: yes, and the chat goes to Auto (`toAuto`). Never for an address. */
  canGoToAuto: z.boolean().optional(),
  /** `always` is about a tool of a plugin, and holds in every chat. Offer it in a menu, not as a third button. */
  isTool: z.boolean().optional(),
  /** That was the answer. */
  wentToAuto: z.boolean().optional(),
  /** The agent itself asks this, and `reason` is what it says about it. Without this, Puffin asks. */
  byAgent: z.boolean().optional(),
  /**
   * What a yes for this chat would allow from now on, in words: "pushes to acme/web". Then there is one
   * more answer: the same `forChat`. It counts while the chat is in Auto with Puffin's safeguards, where
   * nobody judges these. Never for the default branch, a push with force, deleting, merging or publishing.
   */
  forChat: z.string().optional(),
  /** That was the answer. */
  wasForChat: z.boolean().optional(),
});
export type ApprovalItem = z.infer<typeof ApprovalItem>;

/** The agent made a plan and waits, while it changes nothing. The user chooses how to go on, or says what should differ. */
export const PlanItem = z.object({
  ...itemBase,
  kind: z.literal('plan'),
  /** Markdown. */
  text: z.string(),
  /** The name of the helper agent that made it. Null for the agent of the chat itself. */
  helper: z.string().nullable().default(null),
  state: askState,
  /** With a mode, the agent carries the plan out in that mode. Without one it plans on, with the text in mind. */
  answer: z.object({ modeId: id.nullable(), text: z.string().nullable() }).nullable(),
});
export type PlanItem = z.infer<typeof PlanItem>;

/**
 * The agent asks to add a repository to the chat. While `repository.trustedAt` is null, show what
 * its folder brings in the same question: one yes gives both.
 */
export const RepositoryItem = z.object({
  ...itemBase,
  kind: z.literal('repository'),
  repositoryId: id,
  /** Why, in the agent's words. */
  note: z.string(),
  /** What the agent asks for. The user can give the other. */
  access: Access,
  helper: z.string().nullable().default(null),
  state: askState,
  /** Null in an answered one means no. */
  answer: z.object({ access: Access, forProject: z.boolean() }).nullable(),
});
export type RepositoryItem = z.infer<typeof RepositoryItem>;

/** The chat reached its limit. It stays open after the turn, until the user allows more or stops here. */
export const LimitItem = z.object({
  ...itemBase,
  kind: z.literal('limit'),
  /** In dollars, both. What was used can be a little more. */
  limit: z.number(),
  used: z.number(),
  state: z.enum(['open', 'answered']),
  /** The new limit, or `none` to go on without one. Null when the user stopped here. */
  raisedTo: z.union([z.number(), z.literal('none')]).nullable(),
  /** It came when the user chose Continue, so a higher limit goes on with that. */
  isForContinue: z.boolean().optional(),
});
export type LimitItem = z.infer<typeof LimitItem>;

/** Whether a specialist still knows what it did in this chat. "fresh": it was here, but its memory is lost, so it begins with its last summary. */
const before = z.enum(['remembers', 'fresh']);

/** The lead chose another model or effort than the setting of the specialist gives, to fit the task. Only there when the result differs. */
export const Fit = z.object({
  /** Why, in the words of the lead. */
  why: z.string(),
  /** What the setting gives, of the same agent. */
  usual: z.object({ modelId: id, effortId: id.nullable() }),
});
export type Fit = z.infer<typeof Fit>;

/**
 * A specialist looks at one thing for the lead, and only reads. It is one line in the chat (`lookWords`) that opens to all of this.
 * Its steps are in the chat `workerId`, as those of a worker: show them with Read along. Nothing of it waits for the user.
 */
export const LookItem = z.object({
  ...itemBase,
  kind: z.literal('look'),
  specialistId: id,
  /** What it was called then. */
  name: z.string(),
  /** What it has to answer, and why the lead asks. The words of the lead. */
  question: z.string(),
  why: z.string(),
  workerId: id,
  /** Its turn in that chat. Null until it began. */
  workTurnId: id.nullable(),
  agentId: id,
  modelId: id,
  effortId: id.nullable(),
  /** Never more than the setting here, because nobody is asked. */
  fit: Fit.optional(),
  /** Such as that the agent that it wanted is not there. A sentence of Puffin. */
  note: z.string().nullable(),
  before: before.nullable(),
  /** "waiting": others are at work, and it begins when there is a place. */
  state: z.enum(['waiting', 'working', 'done', 'failed', 'stopped']),
  /** What it says, as Markdown. Not checked. Null until it is done. Can be empty when all of it is in `remarks`. */
  answer: z.string().nullable(),
  /** Each thing that it found, the most important first. Also Markdown. */
  remarks: z.array(z.string()),
  /** Files that changed while it looked, so that what it says about them may be old. Say so. */
  changed: z.array(z.string()),
  problem: Problem.nullable(),
  /** Null when its agent did not say. */
  usage: Usage.nullable(),
  startedAt: time.nullable(),
  endedAt: time.nullable(),
});
export type LookItem = z.infer<typeof LookItem>;

/** A member of a team, as it is proposed. */
export const ProposedWorker = z.object({
  name: z.string(),
  /** Not there in a plan from before there were specialists. */
  specialistId: id.optional(),
  /** Of who only reads: why, in a few words. The others have it with each task. */
  why: z.string().optional(),
  /** Such as that the agent that it wanted is not there. A sentence of Puffin, about the choice below. Another choice of the user makes it old: `chosenFor` has the new one. */
  note: z.string().optional(),
  before: before.optional(),
  agentId: id,
  modelId: id,
  effortId: id.nullable(),
  /** After a yes only when specialist, agent, model and effort are still as proposed. */
  fit: Fit.optional(),
  /** After a yes, when it could not have the way of asking that was chosen: what it got instead, and why. */
  otherMode: z.object({ mode: WorkerMode, why: z.string() }).optional(),
  /** It only reads, and looks at the work of all others at the end. There can be two. */
  isReviewer: z.boolean(),
});
export type ProposedWorker = z.infer<typeof ProposedWorker>;

/** The agent proposes a team and waits. Nothing of it starts before the user says yes, unless `isByItself`. `stagesOf` has the order. */
export const TeamItem = z.object({
  ...itemBase,
  kind: z.literal('team'),
  /** Why, in the agent's words. */
  note: z.string(),
  /** The user can choose another agent, model and effort for each. The reviewer is one that Puffin adds. */
  workers: z.array(ProposedWorker),
  /** Titles and texts are the agent's words. `after` has the titles of the tasks that it waits for. The review is not in here. */
  tasks: z.array(z.object({ title: z.string(), text: z.string(), /** Why this one does it, in a few words of the agent. */ why: z.string().optional(), worker: z.string(), after: z.array(z.string()), /** What the worker gets of the files in this chat. */ files })),
  /** The team is at work already, and the lead wants more workers in it. Then there is no reviewer in `workers`, and a yes changes nothing else. */
  isMore: z.boolean().optional(),
  /**
   * Nobody was asked: the user chose “By itself” for this chat, and that is the yes. It is "answered" from the start, and never waits.
   * Show one line, “Started by itself: 4 tasks, 4 agents”, that opens to the plan.
   */
  isByItself: z.boolean().optional(),
  /** What the last teams of the user used, in dollars: at most three, of which the price is known. `pastWords` says it. */
  past: z.object({ count: z.number().int(), least: z.number(), most: z.number() }).optional(),
  /** Agents that cannot work in this team, each with the reason in words. Show them, but do not offer them. */
  withoutAgents: z.array(z.object({ agentId: id, reason: z.string() })),
  /** What to choose first for how much they ask. */
  mode: WorkerMode,
  /** In dollars: the amount to offer beside "no limit" when the chat has none. */
  suggestedLimit: z.number(),
  state: askState,
  /**
   * `isStarted` false means no, and `text` can say what should differ. `mode` is how much the user chose that
   * they ask, also by "By itself". Not there in an answer from before it was kept: `mode` above has the card's.
   */
  answer: z.object({ isStarted: z.boolean(), text: z.string().nullable(), mode: WorkerMode.optional() }).nullable(),
  /**
   * The next two are only on the card with which a team began (`chat.team.itemId`), for the team that it is now.
   * How much those who build are to ask, since the user chose it anew with `setTeamMode` or `letTeamAsk`.
   * Not there: as in `answer.mode`. What each one really has is the mode of its chat.
   */
  modeNow: WorkerMode.optional(),
  /**
   * There after “Let them ask”, for as long as `undoLetTeamAsk` can take it back. `mode` is what `modeNow` was.
   * Of each worker that it changed: what it had, and what it got.
   */
  beforeLetAsk: z.object({ mode: WorkerMode.optional(), workers: z.array(z.object({ chatId: id, mode: WorkerMode, now: WorkerMode })) }).optional(),
});
export type TeamItem = z.infer<typeof TeamItem>;

export const ChangedFile = z.object({
  path: z.string(),
  added: z.number().int(),
  removed: z.number().int(),
  change: z.enum(['added', 'changed', 'deleted']).default('changed'),
  /** Only when that changed (`chmod +x`): whether it can now be run as a program. The text can be the same. */
  canRun: z.boolean().optional(),
  /** Not text, such as a picture. It has no lines to count or show. */
  isBinary: z.boolean().optional(),
});
export type ChangedFile = z.infer<typeof ChangedFile>;

/** The repository's test command in the chat's copy, after the turn. */
export const TestRun = z.object({
  command: z.string(),
  /** "stopped" when work went on before it ended, or the engine stopped. */
  state: z.enum(['running', 'passed', 'failed', 'stopped']),
  /** The last part of what it printed. */
  output: z.string(),
  /** In a chat that Puffin runs by itself: what these tests asked for and is closed there, as in `byItself.open`. */
  wants: z.array(z.string()).optional(),
  /** About `wants`, for the user: what the sandbox refused, what only the tests say, and which program listens on a port. */
  wantsAbout: z.string().optional(),
});
export type TestRun = z.infer<typeof TestRun>;

/** What changed in one repository. */
export const ChangedRepository = z.object({
  repositoryId: id,
  /** In a chat with its own copies: everything that Accept would bring in. Otherwise what this turn changed. */
  files: z.array(ChangedFile),
  /** Null when the repository has no test command, or when the turn did not finish. */
  tests: TestRun.nullable(),
  /** Work in the copy that Accept does not bring along. The same words as in `turn.checkpointGaps`. */
  gaps: z.array(z.enum(['submodules', 'changing-files'])),
  /** Files in the copy that still clash with newer commits. Not all have conflict markers: one can be binary, or deleted on one side. While there are any the result has the problem "conflict" and Accept is refused. */
  clashes: z.array(z.string()).optional(),
  /** The commit that Accept made, and the branch it is on. */
  accepted: z
    .object({
      commit: z.string(),
      branch: z.string(),
      /** Accept made this branch, and left the one of the user as it was. A pull request can come from it. */
      isNewBranch: z.boolean().optional(),
      /** How many newer commits the branch had, that the agent and the tests did not see. */
      newer: z.number().int().default(0),
      /** The user's folder was not on this branch, for example on no branch at all. So only the branch has the work, and the files there did not change. */
      isElsewhere: z.boolean().default(false),
      /** Versions of files that the user saved at the very moment that Puffin replaced them, and where they are now. Say so, or they are lost. */
      saved: z.array(z.object({ path: z.string(), place: z.string() })).default([]),
    })
    .nullable(),
  /** The commit message that the agent proposes, or else one made from the first message. The user can change it: give it to acceptResult. */
  message: z.string().default(''),
  /** Git hooks of the user or the project that do not run at Accept, such as "pre-commit". Say so with it. */
  skippedHooks: z.array(z.string()).default([]),
  /** What else is good to know, in whole sentences. Show them as they are. */
  notes: z.array(z.string()).optional(),
});
export type ChangedRepository = z.infer<typeof ChangedRepository>;

/** What changed. Comes last in a turn, and only when files changed. */
export const ResultItem = z.object({
  ...itemBase,
  kind: z.literal('result'),
  /** Only those with changes, in the order of the chat. */
  repositories: z.array(ChangedRepository),
  /**
   * "shown": only tells what changed, because the chat works in the folder itself.
   * "open": the user can accept it or throw it away, all of it. "replaced": a later result holds everything.
   * "partly-accepted": Puffin was cut off during Accept and could not finish or undo it later;
   * `problem` says why. acceptResult tries the rest again.
   * An open one has a `problem` after an Accept that could not be done, with the code "conflict",
   * "outdated", "cannot-accept", "folder-missing" or "disk-full", and from the start with "conflict" when
   * files still clash. It stays until Accept works, or until there is a newer result.
   */
  state: z.enum(['shown', 'open', 'replaced', 'accepted', 'partly-accepted', 'thrown-away']),
  problem: Problem.nullable(),
  /** It was thrown away and no message was sent since, so bringBackResult still works. */
  canBringBack: z.boolean(),
  /** What the agent proposed as the name of a new branch, as it said it. Nobody checked it: `suggestBranch` gives a name that can be used. */
  branch: z.string().optional(),
  /** Where the copies stood when it was thrown away, when they were put on another branch since. Only for the engine. */
  targets: z.array(z.object({ repositoryId: id, branch: z.string().nullable() })).optional(),
  /** Not there on what was accepted before Puffin wrote it down. */
  acceptedAt: time.optional(),
  /**
   * The titles of tasks that were not in it when the team ended, because the user stopped it and then accepted this or
   * threw it away. Say so, also when it is brought back. While the team is only stopped, its tasks say it themselves.
   */
  missing: z.array(z.string()).optional(),
  /**
   * How the tests left each copy that the chat may change, as a git tree. A later turn that finds the copies like that
   * changed nothing, although the tests wrote something there. Only for the engine.
   */
  asTested: z.array(z.object({ repositoryId: id, tree: z.string() })).optional(),
});
export type ResultItem = z.infer<typeof ResultItem>;

/** One changed file of a result, as whole texts. */
export const FileDiff = z.object({
  /** Null when the file was not there before, or when `omitted` says why it is not here. */
  before: z.string().nullable(),
  /** Null when the file is deleted, or omitted. */
  after: z.string().nullable(),
  omitted: z.enum(['binary', 'too-large']).nullable(),
});
export type FileDiff = z.infer<typeof FileDiff>;

// The next three wait for the user after the turn, as a result does. They are answered with calls of the
// plugin "git" (src/plugins/git/contract.ts). While it is off they only tell what happened.

/** What waits on GitHub's side of the work. "dropped": the user did not want it, or something newer took its place. */
const waitState = z.enum(['open', 'done', 'dropped']);

/** The agent wrote a pull request for each repository. Nothing is on GitHub until the user opens them. */
export const PullRequestItem = z.object({
  ...itemBase,
  kind: z.literal('pull-request'),
  drafts: z.array(
    z.object({
      repositoryId: id,
      /** Where it goes, as `owner/name`, from this branch into that one. */
      repository: z.string(),
      branch: z.string(),
      base: z.string(),
      title: z.string(),
      text: z.string(),
      /** What goes in: the first lines of the newest 20 of its commits. Only with `draftBranchPulls`. */
      commits: z.object({ count: z.number().int(), subjects: z.array(z.string()) }).optional(),
      /** Null until it is open. In an item that is "open" some can be there already, when it was cut off halfway. */
      opened: Source.nullable(),
    }),
  ),
  /** Why not all of them could be opened. */
  problem: Problem.nullable(),
  state: waitState,
});
export type PullRequestItem = z.infer<typeof PullRequestItem>;

/** What the agent would say about a pull request of someone else. The user chooses what is posted, under their name. */
export const ReviewItem = z.object({
  ...itemBase,
  kind: z.literal('review'),
  source: Source,
  /** For the review as a whole. */
  text: z.string(),
  comments: z.array(z.object({ id, path: z.string(), /** In the new file, or in the old one for a line that is gone. */ line: z.number().int(), side: z.enum(['old', 'new']), code: z.string(), text: z.string() })),
  problem: Problem.nullable(),
  /** The ids of the comments that were posted, and where. */
  posted: z.object({ url: z.string(), comments: z.array(id) }).nullable(),
  /** Exactly what the agent read. An approval is for this commit, and refused when there is a newer one. */
  commit: z.string().optional(),
  /** Whether the agent said that all of it is fine. Without comments it can still say that something stands in the way. Absent in a review of an earlier version. */
  isClean: z.boolean().optional(),
  /** What the agent went by, for the user. None of it is posted. */
  looked: z.object({
    /** Its own words about what it looked at besides the change. */
    said: z.string().nullable(),
    /** Files that the change does not touch and that it read, as far as its steps show, and how many more. */
    files: z.array(z.string()),
    more: z.number().int(),
    /** Files with rules of the project, from the default branch `branch`. `read` is what it read of them. `changed`: the pull request changes these, and the agent was not to follow its version. */
    rules: z.object({ branch: z.string(), given: z.array(z.string()), read: z.array(z.string()), changed: z.array(z.string()) }).nullable(),
  }).optional(),
  state: waitState,
});
export type ReviewItem = z.infer<typeof ReviewItem>;

/** What a person or a bot wrote in a pull request. */
const FromOthers = z.object({ id, author: z.string(), text: z.string(), url: z.string() });
/** A thread on code, for `comments` that are in one: how it stands on GitHub, so that it can be shown as one. */
const OnCode = z.object({
  id,
  path: z.string().nullable(),
  line: z.number().int().nullable(),
  /** The ids of what is here, oldest first: of `comments` and of `before`. */
  order: z.array(id),
  /** What else was said in it. */
  before: z.array(z.object({ id, author: z.string(), isMine: z.boolean(), text: z.string() })),
  /** How many of it are not here. */
  more: z.number().int(),
});
export type OnCode = z.infer<typeof OnCode>;
/** A check that failed. Its name and what it said are words of others too. */
const FailedCheck = z.object({ id, name: z.string(), url: z.string().nullable(), said: z.string().nullable(), /** It fails on the target branch too. */ isOlder: z.boolean() });
export type FailedCheck = z.infer<typeof FailedCheck>;

/** Puffin stopped working on the comments of a pull request, and says why. */
export const WatchItem = z.object({
  ...itemBase,
  kind: z.literal('watch'),
  source: Source,
  why: z.enum([
    'disagrees', // the agent thinks that a comment is wrong
    'unclear',
    'too-much', // it asks for more than the pull request is about
    'stranger', // someone without write access, or a bot, wrote it
    'tests-fail',
    'clash', // someone else pushed something that does not go with it
    'sensitive', // the work or an answer holds something that Puffin does not send by itself, such as a key or a change of a workflow
    'rounds', // the set number is reached
    'limit',
    'signed-out', // nobody is signed in to the agent
    'unknown-send', // Puffin cannot find out whether something was sent
    'ready', // the change and the answers are there, and nothing goes before a yes
    'left', // after the last round one point is left: `comments` has their last words, `note` those of the agent
    'check', // a check fails without the change too
  ]),
  /** For the user, in the words of Puffin. */
  text: z.string(),
  /** What the agent says about it. Not checked. */
  note: z.string().nullable(),
  /** What this is about, as others wrote it. */
  comments: z.array(FromOthers),
  threads: z.array(OnCode).optional(),
  checks: z.array(FailedCheck).optional(),
  /** The item of the round that this is about, with its change, tests and answers. */
  roundId: id.optional(),
  /** With "tests-fail": what the tests asked for and is closed. The user can open each, in `answerWatch`. The agent can read those too then. `text` says which of these the sandbox refused, which only the tests name, and what listens on a port. */
  asksFor: z.array(z.string()).optional(),
  state: waitState,
});
export type WatchItem = z.infer<typeof WatchItem>;

/**
 * What Puffin did in one round of watching a pull request, so that the user need not look on GitHub. It
 * is there from the start of the round and grows with it. What the agent did is in the turn itself.
 */
export const RoundItem = z.object({
  ...itemBase,
  kind: z.literal('round'),
  source: Source,
  /** Counts from 1, and again from 1 after the user answered a "watch" item. */
  round: z.number().int(),
  /** After how many the agent stops and asks. */
  mostRounds: z.number().int().optional(),
  /** The chat with what the agent did in it, closed off from this one. */
  workId: id.optional(),
  checks: z.array(FailedCheck).optional(),
  /** What came in, as others wrote it. */
  comments: z.array(FromOthers),
  threads: z.array(OnCode).optional(),
  /** What the agent changed for it. */
  files: z.array(ChangedFile),
  tests: TestRun.nullable(),
  /** What still has to be pushed, for the yes that names it. */
  commit: z.string().nullable().optional(),
  /** Null when nothing was, or not yet. */
  pushed: z.object({ commit: z.string(), branch: z.string(), at: time }).nullable(),
  /** One for each comment that gets one, in full with the line at its end. `url` is null until it is on GitHub. */
  answers: z.array(z.object({ commentId: id, text: z.string(), url: z.string().nullable(), isResolved: z.boolean() })),
  /** Who was asked to look again. */
  askedAgain: z.array(z.string()),
  /** "ready": it waits for a yes. "stopped": a "watch" item says why. What was sent until then is in here. */
  state: z.enum(['working', 'ready', 'sending', 'done', 'stopped']),
  /** The next three only count while it is "working" or "sending". Why it does not go on now; it tries again by itself. */
  problem: Problem.nullable().optional(),
  /** The user paused pull requests, so nothing of it goes out before Go on. */
  isPaused: z.boolean().optional(),
  /** What the user writes in this chat waits until the round is over. `problem` or `isPaused` says why that takes longer. */
  holdsChat: z.boolean().optional(),
});
export type RoundItem = z.infer<typeof RoundItem>;

export const Item = z.discriminatedUnion('kind', [TextItem, StepItem, QuestionItem, ApprovalItem, PlanItem, RepositoryItem, LimitItem, ResultItem, PullRequestItem, ReviewItem, WatchItem, RoundItem, TeamItem, LookItem]);
export type Item = z.infer<typeof Item>;
/** What an agent waits for during its turn. */
export type AskItem = QuestionItem | ApprovalItem | PlanItem | RepositoryItem | TeamItem;

/**
 * One piece of work in a team. It holds only what the engine saw, never what an agent says about how
 * far it is, except for `text`, `summary`, `question` and `findings`. `taskStatus` makes one status of it.
 */
export const Task = z.object({
  id,
  /** The chat of the lead. */
  chatId: id,
  /** The chat of the worker. */
  workerId: id,
  /** The place in the plan. */
  number: z.number().int(),
  title: z.string(),
  /** What has to be done, in the words of the lead. */
  text: z.string(),
  /** Why its worker does it, in a few words of the lead. */
  why: z.string().optional(),
  /** What its worker gets of the files in the chat of the lead. */
  files,
  /** Ids of the tasks that have to be in the work of the lead first. */
  after: z.array(id),
  /** It changes nothing, and looks at the work of all others together. */
  isReview: z.boolean(),
  createdAt: time,
  /** Null until its worker had a turn for it. */
  startedAt: time.nullable(),
  /** What the worker asked the lead, until the lead answers. */
  question: z.string().nullable(),
  /** When the worker gave it to Puffin to check. Null again when it has to go on with it. */
  handedInAt: time.nullable(),
  /** What the worker says that it did. Not checked. */
  summary: z.string().nullable(),
  /** The last check. "returned": something was wrong, and it is with the worker again. Tests are of one repository each. */
  check: z
    .object({
      state: z.enum(['waiting', 'running', 'passed', 'returned']),
      /** Files that clash with what others did meanwhile. */
      clashes: z.array(z.string()),
      tests: z.array(TestRun.extend({ repositoryId: id })),
    })
    .nullable(),
  /** Its tests or the setup of its copy wait until those of this team are done, because they run one at a time on the whole computer. Null when nothing waits. */
  waitsFor: z.object({ chatId: id, title: z.string(), what: z.enum(['tests', 'setup']) }).nullable().optional(),
  /**
   * Its agent is at the limit of the subscription, and the others go on. `until` is null when the agent does not say. `instead` is who
   * could do it now: “Let Claude Code do it” is `letOtherDo` with it. Puffin never changes the agent by itself. Null when it does not wait.
   */
  waitsForAgent: z.object({ agentId: id, agentName: z.string(), until: time.nullable(), /** It is not at a limit: it cannot be held to only reading here. Only another agent helps. */ cannotReview: z.boolean().optional(), instead: z.object({ agentId: id, agentName: z.string(), modelId: id, effortId: id.nullable() }).nullable() }).nullable().optional(),
  /** Repositories of which its worker heard that the tests, which failed already, say something else with its work. It hears that once. */
  heardOfNewFailures: z.array(id).optional(),
  /** What it changed, as it was handed in. */
  changes: z.array(z.object({ repositoryId: id, files: z.array(ChangedFile) })),
  /** When it came into the work of the lead. For a review: when it was over. */
  takenInAt: time.nullable(),
  /** What the reviewer found in it, the last round last. Not checked. */
  findings: z.array(z.object({ text: z.string(), round: z.number().int(), isSolved: z.boolean(), /** The chat of the reviewer. Not known of an older one. */ by: id.optional() })),
  /** A review saw the work as it is now. Null again when something in it changes, and always when the team has no review. */
  reviewedAt: time.nullable(),
  /** The lead took it out of the plan, or the team ended without it. */
  droppedAt: time.nullable(),
  /** A rewind took it away. Windows get such a task only to forget it. */
  removedAt: time.nullable().optional(),
});
export type Task = z.infer<typeof Task>;

/** What agents of a team write to each other, and what Puffin tells them. The user can read all of it. */
export const AgentMessage = z.object({
  id,
  /** The chat of the lead. */
  chatId: id,
  number: z.number().int(),
  /** The chat of who wrote it: a worker or the lead. Null for Puffin itself. */
  from: id.nullable(),
  to: z.array(id).min(1),
  /** What it is about, if that is one task. */
  taskId: id.nullable(),
  /** "question": of a worker to the lead. "handed-in": the summary of a task that came in. "finding": of the reviewer. */
  kind: z.enum(['message', 'question', 'handed-in', 'finding']),
  /** Markdown. */
  text: z.string(),
  /** It wakes who gets it. */
  needsAnswer: z.boolean(),
  /** What who gets it waited for: the answer to a message that needed one, or a word of the lead about an open task. It wakes them too. */
  isAnswer: z.boolean().optional(),
  createdAt: time,
  /** Who does not have it yet. */
  waitingFor: z.array(id),
  /** A rewind took it away, as with a task. */
  removedAt: time.nullable().optional(),
});
export type AgentMessage = z.infer<typeof AgentMessage>;

export const Checkpoint = z.object({
  id,
  chatId: id,
  /** The hidden git commit that holds the files. */
  commit: z.string(),
  createdAt: time,
});
export type Checkpoint = z.infer<typeof Checkpoint>;

const Choice = z.object({ id, name: z.string() });

export const AgentModel = Choice.extend({
  /** Empty when the model has no choice of effort. */
  efforts: z.array(Choice),
  /** Null when there is no choice, or when the agent does not say. Then no effort is a choice too: its own default. */
  defaultEffortId: id.nullable(),
  /** False when Puffin cannot estimate dollars for it. Then a chat's limit does not work, so say that. */
  hasPrice: z.boolean().default(true),
  /** Modes of the agent that do not go with this model, each with the reason in words. Show them, but do not offer them. */
  withoutModes: z.array(z.object({ modeId: id, reason: z.string() })).default([]),
  /** The one that this agent has for hard work, or for all else. Of each at most one; none when Puffin does not know its models. */
  strength: Strength.optional(),
});
export type AgentModel = z.infer<typeof AgentModel>;

/** How much an agent asks. Each agent has modes of its own; take the names and texts from here. */
export const AgentMode = Choice.extend({
  description: z.string(),
  /**
   * What it comes down to, for an icon or a warning. "ask": edits and commands ask. "edits": edits in
   * the project go through. "plan": changes nothing. "auto": the agent judges by itself what to ask.
   * "guarded": Puffin's safeguards say what is asked, for who has no "auto". "full": nothing is asked.
   */
  kind: z.enum(['ask', 'edits', 'plan', 'auto', 'guarded', 'full']),
  /** The agent refuses to change to it during a turn. The window says so beforehand. */
  onlyBetweenTurns: z.boolean().optional(),
  /** What the user should know before they give it to the workers of a team. */
  workersWarning: z.string().optional(),
});
export type AgentMode = z.infer<typeof AgentMode>;

/** An agent on this computer. The id is "claude", "codex" or "antigravity". Not stored: the engine looks it up each time it starts. */
export const Agent = Choice.extend({
  models: z.array(AgentModel),
  defaultModelId: id.nullable(),
  /** From careful to free. Empty when the agent has none; then `chat.modeId` is null. */
  modes: z.array(AgentMode).default([]),
  /** For new chats. The user can choose another with setDefaultMode. */
  defaultModeId: id.nullable().default(null),
  /** Why it cannot be used now, such as not installed. Null when it is ready. */
  problem: Problem.nullable(),
  /** What the user should know although it works, such as a version that was not tested. Whole sentences. */
  warnings: z.array(z.string()).default([]),
  /** Whether a message reaches it while it works. If not, the message waits for the end of the turn. */
  takesMessages: z.boolean().default(true),
  /** Who only reads is closed off from the internet, but not with this agent. Say `onlineWords` where the user chooses or sees it. */
  staysOnline: z.boolean().optional(),
  /** What the user has used of their subscription, as the agent itself says it. Absent when it does not say. */
  subscription: z
    .object({
      /** Such as "Max". Null when it does not say. */
      name: z.string().nullable(),
      /** Each limit apart, such as "5 hours" and "Week". */
      windows: z.array(z.object({ name: z.string(), /** From 0 to 100. */ usedPercent: z.number(), resetsAt: time.nullable() })),
      readAt: time,
    })
    .optional(),
});
export type Agent = z.infer<typeof Agent>;

/** A text that the user keeps to use again. It goes into the reply box, and is not sent by itself. */
export const Prompt = z.object({
  id,
  name: z.string(),
  text: z.string(),
  /** Only offered in this project. Null for all. */
  projectId: id.nullable(),
});
export type Prompt = z.infer<typeof Prompt>;

/** Something in the Inbox that the user wants to see again at a later time. It comes back sooner when its version is another one. */
export const Later = z.object({ id, version: z.string(), until: time });
export type Later = z.infer<typeof Later>;

/** How long the record of what was done stays. */
export const KEEP_DONE = 30 * 24 * 60 * 60_000;
/** Something that Puffin did, for "For your information". */
export const Done = z.object({
  id,
  at: time,
  /**
   * Others see all of these but the last three, under the name of the user: see `isForOthers`. "link": added to the text of a pull request which others belong to it. "review": posted
   * comments. "command": a command of an agent that sends something, as far as Puffin can read it, and that did not fail. The list cannot be complete: say so where it is shown (`NOT_ALL`). "send": a plugin sent something to a service with an account or key of the user; `about` says which plugin and where. "auto-merge" and "no-auto-merge": turned on or off at GitHub, which then merges by itself. "ready": the user marked a draft as ready for review. "update-branch": the user let GitHub bring the newest of the base branch into the branch of a pull request. "reply": the user answered in a thread. "answer": an agent did. "run": a schedule ran. "read": an agent reviewed a
   * pull request, and nothing was posted. "ask": the panel of a plugin asked an agent something; `about` says which plugin and agent, and never what.
   */
  what: z.enum(['push', 'open', 'link', 'reply', 'answer', 'solve', 'reopen', 'ask-review', 'review', 'approve', 'merge', 'auto-merge', 'no-auto-merge', 'ready', 'update-branch', 'command', 'send', 'run', 'read', 'ask']),
  /** "itself": nobody was asked about this one. "yes": after a yes to exactly this. "user": the user did it themselves. Only the first counts as done without them. */
  by: z.enum(['itself', 'yes', 'user']),
  /** With its name at that time, because it can be removed since. */
  project: z.object({ id, name: z.string() }).nullable(),
  /** It can be gone since. */
  chatId: id.nullable(),
  /** The pull request. Its title is what others wrote. */
  source: Source.nullable(),
  /** What it is about when that is no pull request, such as the name of a schedule. */
  about: z.string().nullable(),
  /** Exactly what was sent, on the website. */
  url: z.string().nullable(),
  commit: z.string().nullable(),
  /** Why it was allowed, and what came of it, in sentences of Puffin: "34 lines, only documentation." */
  facts: z.array(z.string()),
});
export type Done = z.infer<typeof Done>;
/** Below the list of what others can see. */
export const NOT_ALL = 'A script or a tool of an MCP server can also send something. Puffin cannot always see that.';
export const isForOthers = ({ what }: Done) => !['run', 'read', 'ask'].includes(what);

/** Such as 09:00, on the clock where the user is. */
export const ClockTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Write the time as 09:00.');

/** What the user hears at a few times in a day, and the stretches between those. */
export const Summary = z.object({
  /** Whether there is a notification. The stretches are there without it too. */
  isOn: z.boolean(),
  times: z.array(ClockTime).min(1).max(4),
  /** When the stretch that is going on began, and when it ends. */
  since: time,
  next: time,
  /** How much was done without the user in it. */
  done: z.number().int(),
  /**
   * It is time to tell the user about this stretch, in which so much was done without them. Tell it together with what waits now, or
   * nothing when there is neither, and then call `seeSummary`. After sleep, or when no window was open, it is one for all of that time.
   */
  due: z.object({ since: time, until: time, done: z.number().int() }).nullable(),
});
export type Summary = z.infer<typeof Summary>;
