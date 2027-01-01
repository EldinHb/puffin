import { z } from 'zod';
import { ToolChoice } from './accounts.ts';
import { FieldValue, From, Plugin, PluginAsk, PluginKey, PluginProposal } from './plugins.ts';
import { Problem } from './problem.ts';
import { Access, Agent, AgentMessage, Attachment, Brought, ChangedFile, Chat, ClockTime, Done, FileDiff, Item, Kept, KeptInView, Later, LowRoom, MOST_FILES, MOST_LINKS, Pointed, Program, Project, ProjectRepository, Prompt, Repository, Source, Summary, Task, Turn, WorkerMode } from './records.ts';
import { AppAsk, AppSaid, Choices, DeviceName, FarBrowserEvent, FarBrowserMethod, FolderName, Folders, PageInput, PageLine, PagePicture, PageSize, REMOTE_OFF, RemoteState } from './remote.ts';
import { Safeguard, SafeguardId } from './safeguards.ts';
import { LARGEST_PASTED, fileSize } from './sizes.ts';
import { Specialist, SpecialistDraft, WithSpecialists } from './specialists.ts';

/** Raise this when messages change in a way an older client or engine cannot follow. */
export const PROTOCOL_VERSION = 9;

// ---- What the window can ask for ----

const id = z.string().min(1);
const text = z.string().trim().min(1, 'Write a message first.');
/** Ids from `addFile`, or of files that this chat has already. With them the text can be empty. */
const files = z.array(id).max(MOST_FILES, `A message can have ${MOST_FILES} files.`).optional();
const hasWords = ({ text, files }: { text: string; files?: string[] | undefined }) => text !== '' || !!files?.length;
const sources = z.array(Source).min(1).max(MOST_LINKS, `A message can have ${MOST_LINKS} links.`).optional();
const WRITE = { message: 'Write a message first.', path: ['text'] };
const anyText = z.string().trim();
const nothing = z.object({});
/** In dollars. */
const limit = z.number().positive('A limit is more than nothing.').max(10_000).nullable();
const command = z.string().trim().min(1).max(10_000).nullable();
/**
 * Made by the window, a new one for each message the user sends. The engine carries out the same one
 * only once, so after a lost connection the window can safely send it again.
 */
const messageId = z.string().min(1).max(100).optional();
/** In order: the agent starts in the first. Every one is there once. */
const repositories = z.array(ProjectRepository.strict()).min(1, 'Choose a repository.').max(20);
const ask = { chatId: id, turnId: id, itemId: id };
const atLimitChats = z.array(z.strictObject({ chatId: id, turnId: id })).min(1).max(500);
const refused = z.array(z.object({ chatId: id, problem: Problem }));
/** After how much a team asks was changed: who got something else, and for whom it is later. */
const teamModeChange = { later: z.array(z.string()), others: z.array(z.object({ name: z.string(), mode: WorkerMode, why: z.string() })) };
/** What someone changed by hand in a copy that went back to an earlier state: each file, and where that version is for 14 days. Name them when there are any. */
const savedFiles = z.object({ saved: z.array(z.object({ path: z.string(), place: z.string() })).default([]) });

/** Pictures from a video with their times in seconds. None when it cannot be decoded. */
export const Stills = z.strictObject({
  seconds: z.number().nonnegative().nullable(),
  /** Null when that is not known. */
  hasSound: z.boolean().nullable(),
  pictures: z.array(z.strictObject({ at: z.number().nonnegative(), picture: z.string().max(1_500_000).regex(/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/) })).max(12),
});
export type Stills = z.infer<typeof Stills>;

/** How the branches are now that the work of a chat can go to, in one repository. */
export const BranchesOf = z.object({
  repositoryId: id,
  hasRemote: z.boolean(),
  /** Where the copy stands, and so where Accept goes without `newBranch`. Null when the user's folder was on no branch. */
  target: z.string().nullable(),
  /** The suggestion first, then the others of this chat, the newest first, the branch that is open in the user's folder and the default one. */
  branches: z.array(z.object({
    name: z.string(),
    /** It belongs to this chat: an Accept made it, or the chat began on its pull request. */
    isOfChat: z.boolean(),
    /** The branch that it began on, when Puffin knows it. */
    base: z.string().nullable(),
    /** Its last commit: the first line, and when it was made. For one that is gone, as Puffin saw it last. */
    last: z.object({ title: z.string(), at: z.number() }).optional(),
    /** False when it is only on this computer, as far as Puffin knows. */
    isOnRemote: z.boolean(),
    /** Open in the user's folder. */
    isOpen: z.boolean(),
    isDefault: z.boolean(),
    /** The default branch, or one with a name that people share: main, master, develop, dev, trunk, release/... */
    isShared: z.boolean(),
    /**
     * "gone": not on this computer any more. The branch of the pull request that the chat began on is "here" when only the remote has it: the chat can go back there, and Accept makes it. "behind": the remote has commits that it does not have, so Accept into it is refused until the user pulls.
     * "ahead": it has commits that its remote does not have; `git.pushToPull` sends those to its pull request. "diverged": both.
     */
    state: z.enum(['here', 'gone', 'behind', 'ahead', 'diverged']),
    /** There is no pull request that Puffin knows, and git says that the default branch has all of it. Accept into it is refused, as with a merged pull request: put the work on the default branch. */
    isMerged: z.boolean().optional(),
    /** As Puffin saw it last, at `seenAt`. "unknown" only when it never did. Accept into one that is merged or closed is refused. */
    pull: z.object({ number: z.number().int(), url: z.string(), state: z.enum(['open', 'merged', 'closed', 'unknown']), seenAt: z.number().optional() }).optional(),
    /** With an open pull request: what `git.pushToPull` would send. `subjects` has the first lines of the newest 20 of its `count` commits: the user can have made some themselves. `commit` is that of the newest `accepted` on this branch, and `result` names it. When that is on the remote already, or this chat accepted nothing there, it is the last commit of the branch, without `result`. */
    toPush: z.object({ commit: z.string(), count: z.number().int(), subjects: z.array(z.string()), result: z.object({ turnId: id, itemId: id }).optional() }).optional(),
  })),
  /** Why Puffin could not look at the remote, or at the repository at all: then there are no `branches`. */
  problem: Problem.nullable(),
});
export type BranchesOf = z.infer<typeof BranchesOf>;

/** How many old branches `loadOldBranches` lists at most, and so how many one `removeBranches` names. */
export const MOST_OLD_BRANCHES = 300;

/** An old branch on one side: on this computer, or on the remote. */
export const BranchSide = z.object({
  /** Its newest commit. */
  commit: z.string(),
  /** The default branch has all of it. */
  isIn: z.boolean(),
  /** How many commits it has that the default branch does not have. Null when that is not known here. */
  own: z.number().int().nullable(),
  /** Why it cannot be removed, as a sentence for the user. Null when it can. */
  stays: z.string().nullable(),
});
export type BranchSide = z.infer<typeof BranchSide>;

/** The branches of one repository that can go, here and on its remote. */
export const OldBranches = z.object({
  repositoryId: id,
  /** The default branch. Null when Puffin cannot tell which that is. */
  trunk: z.string().nullable(),
  /** Null when the repository has none. `address` is without a password. */
  remote: z.object({ name: z.string(), address: z.string() }).nullable(),
  /** The newest last commit first. The default branch and names that people share, such as main, develop and release/..., are never in it. */
  branches: z.array(z.object({
    name: z.string(),
    /** Its newest commit: the first line, when it was made and who made it. */
    last: z.object({ title: z.string(), at: z.number(), by: z.string() }),
    /** Null when it is not on this computer. */
    here: BranchSide.nullable(),
    /** Null when it is not on the remote. When the remote could not be asked, this is what this computer saw last, and `stays` says so. */
    there: BranchSide.nullable(),
    pull: z.object({ number: z.number().int(), url: z.string(), state: z.enum(['open', 'merged', 'closed']) }).optional(),
  })),
  /** How many old branches are not listed. */
  more: z.number().int(),
  /** Why Puffin could not ask the remote or GitHub, or look at the repository at all. */
  problem: Problem.nullable(),
});
export type OldBranches = z.infer<typeof OldBranches>;

/** One side of a branch as the user saw it. Null to leave that side as it is. */
const seenSide = z.strictObject({ commit: z.string().regex(/^[0-9a-f]{40,64}$/), isIn: z.boolean() }).nullable();
const outcome = z.enum(['removed', 'stays']).nullable();

export const requests = {
  /** A project with this folder. When there is one that starts in it, that one is returned. */
  addProject: { params: z.strictObject({ folder: z.string().min(1) }), result: z.object({ projectId: id }) },
  /**
   * Makes a folder known, to put it in a project (updateProject) or a chat (startChat, updateChat).
   * It is in none until then. The same folder always gives the same repository.
   */
  openRepository: { params: z.strictObject({ folder: z.string().min(1) }), result: z.object({ repositoryId: id }) },
  /**
   * The user trusts this folder, and no other. Send back the `brings` that was on screen. When the
   * folder brings something else by now, it is refused with "folder-changed" and the repository is updated.
   */
  trustRepository: { params: z.strictObject({ repositoryId: id, brings: z.array(Brought) }), result: nothing },
  /** What is left out stays as it is. The sandbox counts from the next turn on; the rest for new copies. */
  updateRepository: {
    params: z.strictObject({ repositoryId: id, sandbox: z.boolean().optional(), setup: command.optional(), test: command.optional(), copies: z.array(z.string().trim().min(1)).max(100).optional() }),
    result: nothing,
  },
  /** What is left out stays as it is. `repositories` is the whole new list, for new chats; chats that are there keep theirs. */
  updateProject: {
    params: z.strictObject({ projectId: id, name: z.string().trim().min(1, 'A project needs a name.').optional(), repositories: repositories.optional(), notes: z.string().trim().min(1).max(20_000).nullable().optional() }),
    result: nothing,
  },
  /**
   * A chat exists from its first message on, so there are no empty chats. `repositories` is for
   * another mix than the project has. Refused with "not-trusted" when the user has to trust one first.
   */
  startChat: {
    params: z.strictObject({ projectId: id, agentId: id, modelId: id, effortId: id.nullable(), /** Without it: the default of the agent. */ modeId: id.optional(), limit: limit.default(null), repositories: repositories.optional(), text: anyText, files, /** The engine reads the text of it, and gives it to the agent as what others wrote. */ source: Source.optional(), /** All of them, instead of the one. */ sources, /** What the user pointed at in the browser. */ pointed: Pointed.optional(), /** Without it: what `setWithSpecialists` says. */ withSpecialists: WithSpecialists.optional(), /** As in `updateChat`. Without it: what `setWorkersMode` says, and null for not chosen. */ workersMode: WorkerMode.nullable().optional(), agreesToFull: z.literal(true).optional(), messageId }).refine(hasWords, WRITE),
    result: z.object({ chatId: id }),
  },
  /** The mode that new chats with this agent start in. It comes back as `agent.defaultModeId`. */
  setDefaultMode: { params: z.strictObject({ agentId: id, modeId: id }), result: nothing },
  /**
   * A new title, or another model or effort from the next turn on. Another mode counts at once, also
   * during a turn; a question that is already open stays. When the agent refuses the mode, nothing
   * changes. Another limit counts at once too. A model that does not have the mode of the chat puts
   * it on the most careful one it has. `repositories` is the whole new list, from the next turn on:
   * to add one, or to change its access. One that is there cannot leave the chat.
   */
  updateChat: {
    params: z.strictObject({
      chatId: id,
      title: z.string().trim().min(1, 'A chat needs a title.').optional(),
      modelId: id.optional(),
      effortId: id.nullable().optional(),
      modeId: id.optional(),
      limit: limit.optional(),
      /** Counts at once. A team that is at work goes on. */
      withSpecialists: WithSpecialists.optional(),
      /**
       * Only with "By itself": how much the workers of the next team ask that starts without a card. Null is not
       * chosen. A team that is there keeps what it has. "full" needs `agreesToFull`: the user read `TEAM_FULL_ACCESS`.
       */
      workersMode: WorkerMode.nullable().optional(),
      agreesToFull: z.literal(true).optional(),
      repositories: repositories.optional(),
    }),
    result: nothing,
  },
  /** Makes the engine send a "chat" message with all turns and items of this chat. */
  loadChat: { params: z.strictObject({ chatId: id }), result: nothing },
  /** A picture that a step or message names, as a `data:` address. Null when it is gone. */
  loadPicture: { params: z.strictObject({ pictureId: id }), result: z.object({ picture: z.string().nullable() }) },
  /**
   * Copies a file into Puffin, for a message that comes next. `from` is its full path, and `data` in base64 is for what has
   * none, such as something pasted (20 MB at most). A folder, a file above 500 MB and one that cannot be read are refused with a
   * sentence. What is not sent within two days goes, unless `keepFiles` names it. For a video, `video` is the path to give to `window.puffin.stillsOf`;
   * then `addStills` with what comes of it, before the message is sent.
   */
  addFile: {
    params: z.strictObject({ file: z.union([z.strictObject({ from: z.string().min(1) }), z.strictObject({ name: z.string().max(1000), data: z.string().max(Math.ceil(LARGEST_PASTED / 3) * 4, `This is more than ${fileSize(LARGEST_PASTED)}. Save it as a file first, then add that.`) })]) }),
    result: z.object({ file: Attachment, video: z.string().nullable() }),
  },
  addStills: { params: z.strictObject({ fileId: id, stills: Stills }), result: z.object({ file: Attachment }) },
  /** The user took it out of a message that is not sent, or that they took back. Nothing happens to one that another message has. */
  removeFile: { params: z.strictObject({ fileId: id }), result: nothing },
  /**
   * The files in all drafts of one window, so that they stay as long as those do. `windowId` is an id that the window makes once and
   * keeps. It replaces what that window sent before, and nothing of another. Send it at every connection, when it changes, and once
   * a day: what a window did not send again for 30 days counts no more. Only days on which Puffin works count.
   */
  keepFiles: { params: z.strictObject({ windowId: id.max(200), fileIds: z.array(id).max(10_000) }), result: nothing },
  /**
   * To show a file. `picture` is a `data:` address of an image, or of the first picture from a video: at most 400 pixels, or 2000
   * with `isLarge`. `stills` are all from a video, with `isLarge`. `path` is for `showInFinder`, and null when the file is gone.
   */
  loadFile: { params: z.strictObject({ fileId: id, isLarge: z.boolean().optional() }), result: z.object({ picture: z.string().nullable(), stills: z.array(z.object({ at: z.number(), picture: z.string() })), path: z.string().nullable() }) },
  /**
   * While the agent works, the message waits in `chat.waiting` until the agent can take it. While the plan for a team
   * waits for an answer, the message goes to the agent at once, and the plan gets the state "expired": the agent can propose it again.
   */
  /**
   * `repliesTo`: the id of what the box said that this answers. That is a question without a wait, something in `chat.inView`, or the one
   * question that holds up the agent while nothing else does (`answeredBy`): send that id when the box says “Answer, or write something
   * else”. Without it the message waits, as it can be written before the question came. Refused with "not-found" when that is not open any more.
   */
  /** The engine reads the text of `sources` first, so with those it can take a while. Nothing is sent when one of them cannot be read. */
  sendMessage: { params: z.strictObject({ chatId: id, text: anyText, files, sources, pointed: Pointed.optional(), messageId, repliesTo: id.optional() }).refine(hasWords, WRITE), result: nothing },
  /** Keeps a message in view, or with null takes it away. Of the same message there is one. */
  keepInView: { params: z.strictObject({ chatId: id, itemId: id, text: KeptInView.shape.text.nullable() }), result: nothing },
  /** Takes a waiting message back and returns its text, and what the user pointed at with it. Refused with "already-delivered" when it is too late. */
  takeBackMessage: { params: z.strictObject({ chatId: id, messageId: id }), result: z.object({ text: z.string(), pointed: Pointed.optional(), files: z.array(Attachment).optional(), sources }) },
  /**
   * The agent gets what waits right away, and goes on in the same turn with what it already did. All that waits goes, in its order;
   * `messageId` is the one that the user chose. Only when the `Holdup` of the chat has `canSendNow`. Refused with "already-delivered"
   * when the agent has the message, and with "busy" when it cannot go now: then it still waits, and goes as soon as it can.
   */
  sendWaitingNow: { params: z.strictObject({ chatId: id, messageId: id }), result: nothing },
  /** Sends what is still waiting after a turn was stopped or failed. */
  sendWaiting: { params: z.strictObject({ chatId: id }), result: nothing },
  /**
   * Goes on after a turn that was stopped or failed: the last one, or the earlier one that `unfinishedTurn` gives, such
   * as when the user asked something after stopping. A stopped team goes on too. Refused with "nothing-to-continue"
   * when there is neither, and after `dismissContinue`.
   */
  continueChat: { params: z.strictObject({ chatId: id }), result: nothing },
  /**
   * The user does not want to go on with this turn, the one that `unfinishedTurn` gives. It is kept with the chat
   * (`turn.continueDismissed`), so it holds in every window. Once more for the same turn is no error. Refused with
   * "nothing-to-continue" for another turn. A stopped team keeps its own Continue.
   */
  dismissContinue: { params: z.strictObject({ chatId: id, turnId: id }), result: nothing },
  /**
   * For chats that stand still because their agent is at its limit: they go on by themselves when that is over, or with
   * `isOn: false` no longer. Each names the turn that ended there, so that it counts once. What cannot is in `refused`, and stays as it was.
   */
  goOnLater: { params: z.strictObject({ chats: atLimitChats, isOn: z.boolean() }), result: z.object({ refused }) },
  /**
   * Lets another agent go on with such chats now, each from where it stands. Without a model it is the default of that agent.
   * Refused as a whole when that agent cannot work now or is at its own limit: `limitOf` says so before.
   */
  goOnWith: { params: z.strictObject({ chats: atLimitChats, agentId: id, modelId: id.nullable(), effortId: id.nullable() }), result: z.object({ refused }) },
  /**
   * Gives a chat back to an agent of `chat.tookOver.before`, with the memory that it had, and with what was said since. It starts
   * nothing: the next message or Continue goes to that agent. Refused when the chat went back to before that agent left it.
   */
  returnToAgent: { params: z.strictObject({ chatId: id, agentId: id }), result: nothing },
  /** Stops the agent and takes the chat away. The user's files stay as they are. */
  removeChat: { params: z.strictObject({ chatId: id }), result: nothing },
  /** What is still going on in this project, in sentences, such as "2 agents are at work. They stop." Empty when it can go without a question. */
  lookAtProject: { params: z.strictObject({ projectId: id }), result: z.object({ goesOn: z.array(z.string()), /** False when all of it only waits, such as work to accept. */ stops: z.boolean() }) },
  /**
   * Takes a project away with all its chats, after stopping what works in them. Nothing happens to the folders, branches and files of the user,
   * and what Puffin knows about the repositories stays for other projects. Refused for a plugin that is being made.
   */
  removeProject: { params: z.strictObject({ projectId: id }), result: nothing },
  /**
   * Undoes removeProject for 14 days, with the chats that went with it. So does `addProject` with the same folder. What was stopped stays
   * so: agents have Continue, and schedules and watches are off. Refused with "not-found" when it is too late.
   */
  restoreProject: { params: z.strictObject({ projectId: id }), result: nothing },
  /** Makes a branch in the user's own repository of each `worktree.kept`. `as` differs from `name` when the user has another branch with that name. No file changes. */
  keepBranches: { params: z.strictObject({ chatId: id }), result: z.object({ kept: z.array(z.object({ repositoryId: id, name: z.string(), as: z.string() })) }) },
  /** Brings a removed chat back. Possible for at least a day. */
  restoreChat: { params: z.strictObject({ chatId: id }), result: nothing },
  /** In a chat with a team it stops everyone in it. With the id of a worker only that one, and the lead hears it. continueChat goes on in the same way. */
  stopTurn: { params: z.strictObject({ chatId: id }), result: nothing },
  /** Ends a program that an agent left running, with all that it started. Replies when it is gone. One that is gone already is no error. */
  stopProgram: { params: z.strictObject({ chatId: id, programId: id }), result: nothing },
  /** The same for all programs of the chat. A turn that is going on goes on, with what it started itself. */
  stopPrograms: { params: z.strictObject({ chatId: id }), result: nothing },
  /**
   * Null means no, and `text` can say what should differ; the agent hears it. `workers` names each one of the
   * item, by the name that it has there. One that only reads can be left out: then it does not look. With another `specialistId`
   * someone else does it, who may change files when the first one may. `limit` is for all that the chat and its team use, also before the team, in dollars, or null for no limit;
   * without it the limit of the chat stays as it is.
   */
  answerTeam: {
    params: z.strictObject({
      ...ask,
      answer: z
        .strictObject({
          workers: z.array(z.strictObject({ name: z.string(), specialistId: id.optional(), agentId: id, modelId: id, effortId: id.nullable() })),
          mode: WorkerMode,
          /** The user read `TEAM_FULL_ACCESS` and agrees. Without it "full" is refused. */
          agreesToFull: z.literal(true).optional(),
          /** False: nobody looks at it, also not those in `workers`. */
          withReview: z.boolean(),
          limit: limit.optional(),
        })
        .nullable(),
      text: z.string().trim().min(1).nullable(),
    }),
    result: nothing,
  },
  /**
   * For a task with `waitsForAgent`: another agent does it from here on, as `instead` or as the user chose. Who had it hands over what it has so far.
   * When the team stopped because its agent does not say until when (`until` null), this lets it go on: offer it there too.
   * Refused with "too-late" when it does not wait any more, and with "invalid" when the model or effort could be above what
   * the member had: a choice of the user has to be within that too.
   */
  letOtherDo: { params: z.strictObject({ chatId: id, taskId: id, agentId: id, modelId: id, effortId: id.nullable() }), result: nothing },
  /**
   * How much everyone who builds in the team of this chat asks, from now on: at work, waiting or stopped, for
   * their next tasks and after Continue. Never for one that reviews or looks. A question that is open stays open.
   * `agreesToFull` says that the user read `TEAM_FULL_ACCESS`: without it "full" is refused, also when the team had
   * it before. `others` are those that got a more careful way than `mode`, because their agent or model does not
   * have it; "full" never becomes "auto". `later` are those for whom it only fully counts when their turn of now is
   * over. It takes away what `undoLetTeamAsk` could take back. Refused with "too-late" when the team is done.
   * Only a window can ask this: no agent and no plugin has anything for it.
   */
  setTeamMode: { params: z.strictObject({ chatId: id, mode: WorkerMode, agreesToFull: z.literal(true).optional() }), result: z.object(teamModeChange) },
  /**
   * `setTeamMode` the short way down: brings everyone of the team who is in Auto, Auto with Puffin's safeguards or
   * Full access down to Accept edits, or to Ask where there is no Accept edits. Nobody is made to ask less. `later` as there. `before` names
   * those that it changed, with what each had. It can be taken back with `undoLetTeamAsk`.
   */
  letTeamAsk: { params: z.strictObject({ chatId: id }), result: z.object({ later: z.array(z.string()), before: z.array(z.object({ name: z.string(), mode: WorkerMode })) }) },
  /**
   * Gives back what each had before “Let them ask”, to those whose mode nobody changed since: `changed` names the
   * others, which stay as they are. `agreesToFull` is needed when one of them had Full access. `later` and `others`
   * as in `setTeamMode`. Once. Refused with "too-late" when there is nothing to take back (the card of the team has
   * no `beforeLetAsk`) or the team is done.
   */
  undoLetTeamAsk: { params: z.strictObject({ chatId: id, agreesToFull: z.literal(true).optional() }), result: z.object({ ...teamModeChange, changed: z.array(z.string()) }) },
  /** The words with which a specialist in the chat of a worker (`chat.lead`) began, for “See its instructions”. Several when it was asked again and they had changed; the last ones count. */
  loadInstructions: { params: z.strictObject({ chatId: id }), result: z.object({ all: z.array(z.object({ at: z.number(), text: z.string() })) }) },
  /** Makes the engine send a "messages" message with all that the agents in the team of this chat wrote. */
  loadMessages: { params: z.strictObject({ chatId: id }), result: nothing },
  /** One changed file of a task that was handed in (`task.changes`). */
  loadTaskDiff: { params: z.strictObject({ taskId: id, repositoryId: id, path: z.string().min(1) }), result: FileDiff },
  /** An answer names the chat, turn and item it is for, as they are in the item. */
  answerApproval: {
    /**
     * `forProject` keeps a yes for later turns too. Only when the item has an `address` or `always`. `toAuto` is a yes that also puts the
     * chat in Auto, only when the item says `canGoToAuto`. When the agent does not go to Auto, nothing is answered.
     * `forChat` keeps a yes for this chat, only when the item has `forChat`. It is taken back as the others, with `forgetAllowed`.
     */
    params: z.strictObject({ ...ask, allowed: z.boolean(), forProject: z.boolean().optional(), toAuto: z.boolean().optional(), forChat: z.boolean().optional() }),
    result: nothing,
  },
  /**
   * Null means no. `trusts` is the `brings` that was on screen, when the user had to trust the folder;
   * otherwise null. With `forProject` new chats of the project have it too. The agent goes on with it at once.
   */
  answerRepository: {
    params: z.strictObject({ ...ask, answer: z.strictObject({ access: Access, forProject: z.boolean(), trusts: z.array(Brought).nullable() }).nullable() }),
    result: nothing,
  },
  /**
   * `limit` is the new one, and more than was used, or `none` to go on without one: the agent goes on, or gets the message that
   * waits. Null stops here; the work so far is kept.
   */
  answerLimit: { params: z.strictObject({ ...ask, limit: z.union([limit, z.literal('none')]) }), result: nothing },
  /** One changed file of a result, whatever became of the result. */
  loadDiff: { params: z.strictObject({ ...ask, repositoryId: id, path: z.string().min(1) }), result: FileDiff },
  /**
   * A name for a new branch with this result, to fill in before the user chooses: what the agent proposed, or else words of the
   * commit message or the title. It is free in all its repositories, and at their remotes as far as they are known here.
   */
  suggestBranch: { params: z.strictObject(ask), result: z.object({ name: z.string() }) },
  /**
   * Brings an open result into all its repositories, on this computer only, with a commit in each.
   * When one of them cannot take it, none changes and the message names that one. Files the user is
   * changing stay as they are; if one of them is in the result, it is refused with "cannot-accept".
   * "conflict" means that newer commits clash with it, "outdated" that it first has to go on the branch
   * as it is now. `messages` has the commit messages that the
   * user changed; a repository without one gets the `message` of the result.
   */
  acceptResult: {
    params: z.strictObject({
      ...ask,
      messages: z.array(z.strictObject({ repositoryId: id, message: z.string().trim().min(1, 'A commit needs a message.').max(20_000) })).default([]),
      /**
       * Makes this branch for it, in all its repositories, and leaves the user's own branches and files as they are. Refused when one of them has it already.
       * The rest of a partly accepted result goes where the first part went: with `newBranch` the branch of an `accepted` with `isNewBranch`, and without it otherwise. Anything else is refused, with where it goes.
       */
      newBranch: z.string().trim().min(1).max(200).optional(),
      /**
       * Only with `newBranch`, when the chat stands on a branch that it made itself: the new one then has the commits of that
       * one too. These are the names of those, as the user saw them: one, or more when its repositories stand on others. Refused without it. For a branch without those commits, call
       * `chooseBranch` first: then the result and its tests are about the work alone.
       */
      buildsOn: z.array(z.string().min(1)).min(1).optional(),
    }),
    result: nothing,
  },
  /**
   * The branches that the work of this chat can go to, and how they are now. Without `looks` it is what this computer knows, with what Puffin
   * saw last on the remote: that comes at once and can be asked as often as you like. With it Puffin asks the remotes and GitHub first, which takes a moment: do that when the user
   * opens the card, the menu or the list. When something becomes different, a message "branches" says that it is time to ask again.
   */
  loadBranches: { params: z.strictObject({ chatId: id, looks: z.boolean().optional() }), result: z.object({ repositories: z.array(BranchesOf) }) },
  /**
   * All that a branch of the chat changes since it began on its `base`, the default branch when `loadBranches` has none. Also after it was merged. Without a connection and also
   * while the agent works: it only reads. Refused with "not-found" and words for the user when Puffin cannot say what it changes: the branch is gone, or nothing tells where it began.
   */
  loadBranchChanges: { params: z.strictObject({ chatId: id, repositoryId: id, branch: z.string().min(1) }), result: z.object({ /** The name of the branch that it is compared with. */ base: z.string(), /** For `loadBranchDiff`: what was looked at. */ commit: z.string(), files: z.array(ChangedFile) }) },
  /** One of those files. Refused with "outdated" when the branch does not have that commit any more: load the changes again. */
  loadBranchDiff: { params: z.strictObject({ chatId: id, repositoryId: id, branch: z.string().min(1), commit: z.string().regex(/^[0-9a-f]{40,64}$/), path: z.string().min(1) }), result: FileDiff },
  /**
   * Gets the newer commits of the remote into a branch of the chat that is "behind" and is not open in any folder of the user. It only goes forward: refused with "diverged" when both
   * have commits, and for a branch that is open, or that a rebase or bisect in a folder comes back to: that is for `git.pull`. No file, stash or open branch of the user changes, and the copy of the chat does not either.
   */
  getNewerCommits: { params: z.strictObject({ chatId: id, repositoryId: id, branch: z.string().min(1) }), result: z.object({ count: z.number().int() }) },
  /** The old branches of a repository. It always asks the remote, which takes a moment. */
  loadOldBranches: { params: z.strictObject({ repositoryId: id }), result: OldBranches },
  /**
   * Removes branches, on this computer and on the remote. Send what the user saw: `address` is `remote.address`, null when there was no remote, and each side that goes has its `commit`
   * and `isIn`. What moved since is refused for that branch, with why in `problem`, and the others go on. In the answer `here` and `there` are null where nothing was asked.
   * `kept` names the refs that still hold the commits of what was removed.
   */
  removeBranches: {
    params: z.strictObject({
      repositoryId: id,
      address: z.string().min(1).nullable(),
      branches: z.array(z.strictObject({ name: z.string().min(1), here: seenSide, there: seenSide }).refine(({ here, there }) => here || there, 'Choose where to remove the branch: here, on the remote, or both.'))
        .min(1, 'Choose a branch.')
        .max(MOST_OLD_BRANCHES, `At most ${MOST_OLD_BRANCHES} branches can be removed at once.`)
        .refine((all) => new Set(all.map(({ name }) => name)).size === all.length, 'A branch is named twice.'),
    }),
    result: z.object({ branches: z.array(z.object({ name: z.string(), here: outcome, there: outcome, kept: z.array(z.string()), problem: Problem.nullable() })) }),
  },
  /**
   * Puts the copies, with the work that is not accepted yet, on another branch. An open result then shows what Accept adds
   * there, and its tests run again. `branch` is one of `loadBranches`; null is the default branch, as it is on the remote when a pull request of this
   * chat was merged. Without a connection it is that branch as this computer knows it, when that has the merged work, and a step says so; otherwise it is refused. All repositories move or none, and one that is not named stays. Refused while the agent or its team works.
   * `buildsOn` names the branches without which the work cannot be there: then nothing changed. Empty when it is done. Offer to accept into a new branch with `buildsOn`.
   */
  chooseBranch: {
    params: z.strictObject({ chatId: id, places: z.array(z.strictObject({ repositoryId: id, branch: z.string().min(1).nullable() })).min(1) }),
    result: z.object({ buildsOn: z.array(z.string()) }),
  },
  /**
   * After "conflict" or "outdated": puts the work in the chat's copies on the branch as it is now. When
   * that clashes, or files still did, the agent solves it and a new result follows; otherwise the same
   * result shows what it became, and no turn starts.
   */
  solveConflict: { params: z.strictObject(ask), result: nothing },
  /**
   * After the user solved `clashes` by hand in the copy: the same result shows the copy as it is now, with
   * what still clashes. No turn starts. A file without conflict markers counts as solved when it was
   * changed or deleted, and also as it is now: this is where the user says that it is right.
   */
  lookAgain: { params: z.strictObject(ask), result: nothing },
  /** Puts all copies of the chat back to where the result began. */
  throwAwayResult: { params: z.strictObject(ask), result: nothing },
  /** Undoes throwAwayResult, as long as the result says `canBringBack`. */
  bringBackResult: { params: z.strictObject(ask), result: savedFiles },
  /**
   * Takes this turn and all after it away, with what they changed in all copies of the chat. The agent
   * forgets them too. What was accepted stays. With a team only when it does not work, and one that was
   * stopped only as a whole: from the message with which it began, or an earlier one. Its tasks go too. Returns what the user wrote, for the draft.
   */
  rewind: { params: z.strictObject({ chatId: id, turnId: id }), result: z.object({ text: z.string(), /** Of those messages. They can be sent again with their ids. */ files: z.array(Attachment).optional(), /** At most so many as one message can have. */ sources }) },
  /** Possible while `chat.rewoundAt` is set. */
  undoRewind: { params: z.strictObject({ chatId: id }), result: savedFiles },
  /** Everything that Puffin took away or replaced and still has, newest first. Reading it can take a second. */
  listKept: { params: z.strictObject({}), result: z.object({ kept: z.array(Kept), /** Free on the disk, in bytes. */ free: z.number() }) },
  /** Deletes these for good, before their time. Only after the user chose them. */
  deleteKept: { params: z.strictObject({ ids: z.array(id).min(1) }), result: nothing },
  /** Takes back that an address was allowed. It is asked again from the next turn on. */
  forgetAddress: { params: z.strictObject({ repositoryId: id, address: z.string().min(1) }), result: nothing },
  /** Takes back an “always” of the user (`repository.allowed`). It is asked again from the next turn on. */
  forgetAllowed: { params: z.strictObject({ repositoryId: id, id }), result: nothing },
  /** Choices are labels of options. Text is the user's own answer, beside or instead of a choice. */
  /**
   * To one with `meanwhile` it goes as a message with `repliesTo`: at the next step of the agent, or it starts a turn.
   * The first answer counts; after it every other one is refused with "already-answered".
   */
  answerQuestion: {
    params: z.strictObject({ ...ask, choices: z.array(z.string()), text: z.string().trim().min(1).nullable() }),
    result: nothing,
  },
  /** "Fine as it is", for one with `meanwhile`: the agent goes on as it said. It starts nothing. */
  leaveQuestion: { params: z.strictObject(ask), result: nothing },
  /**
   * With a mode: carry the plan out in it, and `chat.modeId` becomes that mode. Offer every mode of
   * the agent that does not plan and that the model has. Without one: plan on; `text` says what should differ.
   */
  answerPlan: {
    params: z.strictObject({ ...ask, modeId: id.nullable(), text: z.string().trim().min(1).nullable() }),
    result: nothing,
  },
  /** The user has seen how this turn ended, or leaves it. Then it is not in the Inbox any more. */
  seeChat: { params: z.strictObject({ chatId: id, turnId: id }), result: nothing },
  /** Puts something in the Inbox away until a time, or with null back in the list. */
  putLater: { params: z.strictObject({ all: z.array(z.strictObject({ id, version: z.string() })).min(1).max(1000), until: z.number().nullable() }), result: nothing },
  /** All that was done in the last 30 days, the newest first. A change "done" tells what comes after. */
  listDone: { params: z.strictObject({}), result: z.object({ all: z.array(Done) }) },
  /** When the user hears what waits and what was done, and whether they do. */
  setSummaries: { params: z.strictObject({ isOn: z.boolean(), times: z.array(ClockTime).min(1, 'Choose at least one time.').max(4, 'Four times a day is the most.') }), result: nothing },
  /** The user was told what was `due`, or there was nothing to tell. `until` says which one. */
  seeSummary: { params: z.strictObject({ until: z.number() }), result: nothing },
  /** A new one without an id. */
  savePrompt: { params: z.strictObject({ id: id.optional(), name: z.string().trim().min(1, 'A prompt needs a name.').max(100), text, projectId: id.nullable() }), result: z.object({ id }) },
  removePrompt: { params: z.strictObject({ id }), result: nothing },
  /**
   * A new one without an id, and then it is on. With the id of one of Puffin’s it is changed. With an id that is gone it comes back: that is Undo for Remove, and
   * Undo for Reset is saving what was there. Refused with the sentence of `specialistProblem`. One of a plugin cannot be changed, only copied.
   */
  saveSpecialist: { params: z.strictObject({ id: id.optional(), specialist: SpecialistDraft }), result: z.object({ id }) },
  /** On or off. `version` is `plugin.version`, only for one of a plugin that is turned on: the user saw exactly these words. */
  switchSpecialist: { params: z.strictObject({ id, isOn: z.boolean(), version: z.string().optional() }), result: nothing },
  /** One of Puffin’s, as Puffin made it. It stays on or off. */
  resetSpecialist: { params: z.strictObject({ id }), result: nothing },
  /** One of the user. A specialist at work keeps the words with which it began, whatever happens here. */
  removeSpecialist: { params: z.strictObject({ id }), result: nothing },
  /** “With specialists” for new chats. Another choice than “By itself” forgets `setWorkersMode`. */
  setWithSpecialists: { params: z.strictObject({ withSpecialists: WithSpecialists }), result: nothing },
  /** “How much they ask” for new chats, only with "By itself". As `workersMode` of `updateChat`. */
  setWorkersMode: { params: z.strictObject({ workersMode: WorkerMode.nullable(), agreesToFull: z.literal(true).optional() }), result: nothing },
  /** One of Puffin's safeguards on or off. It counts from the next thing that an agent does, also in a turn that goes on. Only the window asks this. */
  setSafeguard: { params: z.strictObject({ id: SafeguardId, isOn: z.boolean() }), result: nothing },
  /** All safeguards as Puffin made them. */
  resetSafeguards: { params: z.strictObject({}), result: nothing },
  /** What the agent itself can do by name in this project, such as its skills. `text` is what to put in the reply box. */
  agentCommands: { params: z.strictObject({ agentId: id, projectId: id }), result: z.object({ commands: z.array(z.object({ name: z.string(), description: z.string(), text: z.string() })) }) },
  /** Off: everything of it stops, and nothing of it is on the screen. What it kept is there when it is on again. */
  setPlugin: { params: z.strictObject({ pluginId: id, isOn: z.boolean() }), result: nothing },
  /** One of `manifest.settings` of a plugin from outside. Null goes back to the default. */
  setPluginField: { params: z.strictObject({ pluginId: id, field: id, value: FieldValue.nullable() }), result: nothing },
  /** Deletes one that the user gave. To give one, use `setPluginKey` of the bridge. */
  removePluginKey: { params: z.strictObject({ pluginId: id, keyId: id }), result: nothing },
  /** These four are for the app, which encrypts and opens them. No request gives a key. What `binding` says goes with the key into what is encrypted. */
  bindPluginKey: { params: z.strictObject({ pluginId: id, keyId: id, hash: id }), result: z.object({ binding: z.string() }) },
  putPluginKey: { params: z.strictObject({ pluginId: id, keyId: id, binding: z.string(), key: PluginKey, sealed: z.string().max(20_000) }), result: nothing },
  closedPluginKeys: { params: z.strictObject({}), result: z.object({ keys: z.array(z.object({ pluginId: id, keyId: id, sealed: z.string() })) }) },
  openPluginKeys: { params: z.strictObject({ keys: z.array(z.strictObject({ pluginId: id, keyId: id, sealed: z.string(), /** Null when it could not be opened. */ text: z.string().nullable() })) }), result: nothing },
  /** Whether agents have to ask before they use this tool of a plugin. Only after the user chose it. `hash` is the version that they have in view. */
  setPluginTool: { params: z.strictObject({ pluginId: id, hash: id, tool: id, choice: ToolChoice }), result: nothing },
  /**
   * Whether the user is asked before each question of this plugin to an agent: `outside.asksFirst`. Only after a click of the user.
   * `hash` is the version that they have in view. An update that wants more, or says something else, sets it to true again.
   */
  setPluginAsksFirst: { params: z.strictObject({ pluginId: id, hash: id, asksFirst: z.boolean() }), result: nothing },
  /** The answer of the user to a `PluginAsk` that "asks". Yes is for this one alone. Refused with "already-answered" when it is gone. */
  answerPluginAsk: { params: z.strictObject({ askId: id, allowed: z.boolean() }), result: nothing },
  /** The user stops one that "works". Nothing happens when it is over. */
  stopPluginAsk: { params: z.strictObject({ askId: id }), result: nothing },
  /** For the app: this panel is gone, and what it asked ends. From afar it is the same as `closeFarPanel`. */
  panelClosed: { params: z.strictObject({ panelId: id }), result: nothing },
  /**
   * The user chose that the panels of this plugin are also drawn in the browser of their other devices: `outside.isDrawnAfar`. Only after a
   * click of the user. `hash` is the version that they have in view. An update that wants more, or says something else, sets it to false again.
   */
  setPluginAfar: { params: z.strictObject({ pluginId: id, hash: id, isDrawnAfar: z.boolean() }), result: nothing },
  /**
   * Only from afar: a panel for a frame in the page of this device. `file` is an .html file of the plugin, of exactly the version `hash`.
   * `path` is where the door gives it, and goes with the panel. Refused with "plugin-off" when this version is not on, with "no-access" when the user
   * did not choose `isDrawnAfar`, with "not-found" when it has no such file, and with "busy" when this connection has too many. A panel ends with the
   * connection, and when the plugin is turned off, changes its version or may not be drawn from afar any more: `plugin` changes say which.
   * `callPlugin` and `watchPlugin` for it name it with `panelId`, and never give `from`: the engine knows who it is. "not-found" when it is gone.
   */
  openFarPanel: { params: z.strictObject({ pluginId: id, hash: id, file: z.string().min(1).max(200), /** Where the user has it open. All that it can ask is about this project. */ projectId: id.nullable(), chatId: id.nullable() }), result: z.object({ panelId: id, path: z.string() }) },
  /** What it follows and what it asked an agent end with it. One that is gone already is no error. */
  closeFarPanel: { params: z.strictObject({ panelId: id }), result: nothing },
  /**
   * What the user fills in for one of `manifest.accounts`: each of its `fill`, and "client" when the plugin names none. An empty one
   * is left out. `isPlain`: their app only has `http://localhost`; only when `mayBePlain`. A change signs out.
   */
  setPluginAccount: { params: z.strictObject({ pluginId: id, accountId: id, hash: id, filled: z.record(z.string(), z.string().max(200)), isPlain: z.boolean() }), result: nothing },
  /** Deletes the tokens here. To sign in, use `signIn` of the bridge. */
  signOutPlugin: { params: z.strictObject({ pluginId: id, accountId: id }), result: nothing },
  /** These five are for the app, which has the browser and the Keychain. `toSeal` goes into the Keychain and nowhere else. The sign-in ends with this connection. */
  beginPluginSignIn: { params: z.strictObject({ pluginId: id, accountId: id, hash: id, port: z.number().int().min(1024).max(65535) }), result: z.object({ signInId: id, address: z.string(), toSeal: z.string() }) },
  /** `address` is where the browser came back. False when that is not the answer, and then it goes on. */
  answerPluginSignIn: { params: z.strictObject({ signInId: id, address: z.string().max(20_000), sealed: z.string().max(20_000) }), result: z.object({ isIt: z.boolean() }) },
  cancelPluginSignIn: { params: z.strictObject({ signInId: id }), result: nothing },
  closedPluginAccounts: { params: z.strictObject({}), result: z.object({ accounts: z.array(z.object({ pluginId: id, accountId: id, sealed: z.string() })) }) },
  openPluginAccounts: { params: z.strictObject({ accounts: z.array(z.strictObject({ pluginId: id, accountId: id, sealed: z.string(), /** Null when it could not be opened. */ text: z.string().nullable() })) }), result: nothing },
  /** One of `manifest.commands` with `runs`. `chatId` is the chat in view. Takes until the plugin is done with it, half a minute at most. */
  runPluginCommand: { params: z.strictObject({ pluginId: id, commandId: id, projectId: id.nullable(), chatId: id.nullable() }), result: nothing },
  /** Puffin was opened without the plugins that the user added: none of them runs, also not for agents, until a window says otherwise. What is on stays chosen. */
  leaveOutPlugins: { params: z.strictObject({ isOut: z.boolean() }), result: nothing },
  /** The projects that are on the screen of this window. There the code of plugins with slots runs. Send it at every change, and after a new connection. */
  showPlugins: { params: z.strictObject({ projectIds: z.array(id).max(50) }), result: nothing },
  /** Something of this version ended that should not. The app says it. Three times in ten minutes and it is turned off, with the reason in `outside.stopped`. */
  pluginFailed: { params: z.strictObject({ pluginId: id, hash: id, message: z.string().max(500) }), result: nothing },
  /**
   * Looks at a plugin in a folder (a whole path) or at a git address (https or ssh). Of the address it gets one commit,
   * which can take a minute. Nothing of it runs. What it finds can be installed for half an hour.
   */
  lookAtPlugin: { params: z.strictObject({ from: z.string().trim().min(1).max(2000), branch: z.string().trim().min(1).max(200).nullable().default(null) }), result: z.object({ proposal: PluginProposal }) },
  /**
   * A project in which a plugin is made, with a repository that Puffin makes. `from` is an installed plugin to go on with: one
   * that was made here goes on in its own project, and of another it is a copy. The user starts a chat there like in any project.
   */
  startStudio: { params: z.strictObject({ name: z.string().trim().min(1).max(40), from: id.nullable().default(null) }), result: z.object({ projectId: id }) },
  /** What is in the copy of a chat in such a project, for “Review and install”. After the yes: `acceptResult`, and then `installPlugin`. */
  lookAtStudio: { params: z.strictObject({ chatId: id }), result: z.object({ proposal: PluginProposal }) },
  /** Looks again where an installed one came from. Only when the user asks. */
  lookForUpdate: { params: z.strictObject({ pluginId: id }), result: z.object({ proposal: PluginProposal }) },
  /** The yes of the user, for exactly what was found and shown. Also for an update. A new one is on right away. */
  installPlugin: { params: z.strictObject({ proposalId: id }), result: z.object({ pluginId: id }) },
  /**
   * Goes to another one of `outside.versions`. Its data becomes what it was when that version was replaced. When it may do
   * more than the one in use, nothing changes yet: show the rights of `proposal`, and `installPlugin` goes there.
   */
  usePluginVersion: { params: z.strictObject({ pluginId: id, hash: id }), result: z.object({ proposal: PluginProposal.nullable() }) },
  /** A font, by its `file` in `theme.fonts`, of the version in use or one that was just looked at. The .woff2 in base64. The hash of a proposal is `proposal.hash`. */
  loadPluginFont: { params: z.strictObject({ pluginId: id, hash: id, file: id }), result: z.object({ data: z.string() }) },
  /** It stops at once, and can come back for 14 days. With `isForGood` it is gone now, with its data. */
  removePlugin: { params: z.strictObject({ pluginId: id, isForGood: z.boolean().default(false) }), result: nothing },
  undoRemovePlugin: { params: z.strictObject({ pluginId: id }), result: nothing },
  /** What `name` takes and gives is in the contract of the plugin. Refused with "plugin-off" when it is not on. */
  callPlugin: { params: z.strictObject({ pluginId: id, name: id, params: z.unknown(), from: From.optional(), /** The user clicked or typed in this panel for it, just now. Only who draws the panel knows that: the app, or the page of a device. */ byUser: z.boolean().optional(), /** The panel that asks. The app fills it in too. From afar it is one of `openFarPanel`, without `from`. */ panelId: id.optional() }), result: z.object({ value: z.unknown() }) },
  /**
   * Follows a topic of a plugin; its values come as "plugin" messages with this `watchId`, made by the
   * window. It ends with the connection. After a new one, ask again: the first value is complete.
   */
  watchPlugin: { params: z.strictObject({ watchId: id, pluginId: id, topic: id, params: z.unknown(), from: From.optional(), /** As in `callPlugin`. No topic depends on it; a page says it in the same way for both. */ byUser: z.boolean().optional(), /** As in `callPlugin`. */ panelId: id.optional() }), result: nothing },
  unwatchPlugin: { params: z.strictObject({ watchId: id }), result: nothing },
  /** Send true each time the user comes back to the window: what follows the disk looks again at once. While it is hidden, nothing looks by itself. */
  setInView: { params: z.strictObject({ isInView: z.boolean() }), result: nothing },
  /** Whether the user can come from other devices. How it goes comes in `remote`. Off ends all connections from afar at once; the devices stay paired. */
  setRemote: { params: z.strictObject({ isOn: z.boolean() }), result: nothing },
  /**
   * A code for one new device, in place of the one before. `link` is the address with the code behind the `#`, such as for a QR code. Refused with "remote-off" when it is not "on".
   * The code is only in this answer. When it was used the new device is in `remote.devices`, and `remote.pairingEndsAt` is null.
   */
  startPairing: { params: z.strictObject({}), result: z.object({ code: z.string(), link: z.string(), endsAt: z.number() }) },
  /** Ends the code that this connection asked for, and no other. With `code` only when it is still that one, so that a dialog that closes late leaves the next code alone. */
  cancelPairing: { params: z.strictObject({ code: z.string().max(100).optional() }), result: nothing },
  renameDevice: { params: z.strictObject({ deviceId: id, name: DeviceName }), result: nothing },
  /** Ends its connections at once. It has to be paired again. A device that removes itself hears "refused" with "not-paired" instead of a reply. */
  removeDevice: { params: z.strictObject({ deviceId: id }), result: nothing },
  /**
   * Only from afar. A server on localhost of this computer, as a page in the browser of the device: `port` is where it listens, `path` where to go
   * there, beginning with "/". Gives the address to open, in a new tab or the browser of the device. It signs in whoever opens it first, once and
   * within 60 seconds, so ask again for each time. That port then stays reachable for this device until `closeLocal`, until Remote is turned off,
   * or until nobody asked it anything for 12 hours (`remote.localPorts`). Refused with "not-found" when nothing listens there, "invalid" for a
   * port of Puffin, "busy" when 8 are open, and "remote-off".
   */
  openLocal: { params: z.strictObject({ port: z.number().int().min(1).max(65_535), path: z.string().max(2000) }), result: z.object({ address: z.string() }) },
  /** No device can reach this port any more, and what is open there ends. Nothing when it is not open. */
  closeLocal: { params: z.strictObject({ port: z.number().int().min(1).max(65_535) }), result: nothing },
  /** The folders in a folder of the computer that the engine is on. Null is the home folder of the user. Refused with "no-access" or "folder-missing". */
  listFolders: { params: z.strictObject({ path: z.string().min(1).nullable() }), result: Folders },
  /** A new folder in this one. */
  makeFolder: { params: z.strictObject({ path: z.string().min(1), name: FolderName }), result: z.object({ path: z.string() }) },

  // The browser of the computer that the engine is on. Only for clients from afar: the window there asks the app itself, with
  // `window.puffin.browse`. All but `openApp` and `followBrowser` are refused with "app-closed" when the app is not open there, and with "plugin-off".

  /** As `window.puffin.browse`: `params` and `value` are those of `browserRequests`, for all but what is about the window there. */
  browse: { params: z.strictObject({ method: FarBrowserMethod, params: z.unknown() }), result: z.object({ value: z.unknown() }) },
  /** From now on the message `browser` comes, until the connection ends. */
  followBrowser: { params: z.strictObject({}), result: z.object({ /** Whether the app is open there. The event "app" says when that changes. */ isThere: z.boolean() }) },
  /**
   * From now on the message `picture` comes for this page, until `leavePage` or the end of the connection. Ask it again when the size changes.
   * Follow only what is in view. Nobody else notices it, unless nobody decided yet how large the page is: see `sizedBy`.
   */
  followPage: { params: z.strictObject({ pageId: id, ...PageSize.shape }), result: nothing },
  leavePage: { params: z.strictObject({ pageId: id }), result: nothing },
  /** That it is on the screen, so that the next one can come. */
  drewPicture: { params: z.strictObject({ pageId: id, number: z.number().int() }), result: nothing },
  /** Only for a page that you follow. Refused with "outdated" when the page got another size since your last picture, so that no click lands elsewhere. */
  inputPage: { params: z.strictObject({ pageId: id, input: PageInput }), result: z.object({ /** The user has to choose first. */ choices: Choices.nullable() }) },
  /** The text that is selected in the page, for the clipboard of the device. Nothing of a field for a password. */
  copyInPage: { params: z.strictObject({ pageId: id, isCut: z.boolean().default(false) }), result: z.object({ text: z.string() }) },
  /** The page as text, such as for a screen reader. Ask again when it changed. What is in a frame of another site is not in it. */
  readPage: { params: z.strictObject({ pageId: id }), result: z.object({ lines: z.array(PageLine), /** There was more. */ isCut: z.boolean() }) },
  /** To the event "asks-file", with ids of files that were added. None: the user gives none. */
  givePageFiles: { params: z.strictObject({ pageId: id, askId: id, fileIds: z.array(id).max(MOST_FILES) }), result: nothing },
  /** Opens the Puffin app on the computer that the engine is on, behind what is on the screen there. The event "app" says when it is ready. Refused with "only-there" when Puffin runs from its source. */
  openApp: { params: z.strictObject({}), result: nothing },
  /** Only for the app: it has the browser. Then `app-ask` comes. */
  serveBrowser: { params: z.strictObject({}), result: nothing },
  /** Only for the app: what it says to those from afar. */
  tellFar: { params: AppSaid, result: nothing },
} as const;

export type Method = keyof typeof requests;
export type Params<M extends Method> = z.input<(typeof requests)[M]['params']>;
export type Result<M extends Method> = z.output<(typeof requests)[M]['result']>;
export type Reply<M extends Method> = { ok: true; value: Result<M> } | { ok: false; problem: Problem };

// ---- From the window to the engine ----

export const Hello = z.strictObject({
  type: z.literal('hello'),
  protocol: z.number(),
  build: z.string(),
  /** The number of the last change this client saw, or null to start from nothing. */
  since: z.number().nullable(),
});
export type Hello = z.infer<typeof Hello>;

export const Request = z.strictObject({
  type: z.literal('request'),
  id: z.number(),
  method: z.string(),
  params: z.unknown(),
});
export type Request = z.infer<typeof Request>;

/** Asks for a sign of life. The engine answers with "pong", also while it is working. */
export const Ping = z.strictObject({ type: z.literal('ping') });

export type ClientMessage = Hello | Request | z.infer<typeof Ping>;

// ---- From the engine to the window ----

/** Everything needed to draw the app before a chat is opened. */
export const Snapshot = z.object({
  projects: z.array(Project),
  agents: z.array(Agent),
  /** All that are known, also those that are only in a chat. */
  repositories: z.array(Repository),
  chats: z.array(Chat),
  /** The last turn of each chat. */
  turns: z.array(Turn),
  /** Of each chat what waits for the user, and its last result. */
  items: z.array(Item),
  /** Of all teams: the chats of the workers, whose turns and items are in here too, and the tasks. */
  workers: z.array(Chat).default([]),
  tasks: z.array(Task).default([]),
  plugins: z.array(Plugin).default([]),
  prompts: z.array(Prompt).default([]),
  /** Puffin’s own first, then those of the user, then those of plugins. */
  specialists: z.array(Specialist).default([]),
  withSpecialists: WithSpecialists.default('ask'),
  /** “How much they ask” for new chats with “By itself”. Null or not there when the user did not choose it. */
  workersMode: WorkerMode.nullable().optional(),
  /** Puffin's safeguards as they are now, in the order of the page. */
  safeguards: z.array(Safeguard).default([]),
  /** Set while the disk is nearly full and things are kept. */
  lowRoom: LowRoom.nullable().default(null),
  /** Of all chats, what their agents left running. */
  programs: z.array(Program).default([]),
  later: z.array(Later).default([]),
  summary: Summary.nullable().default(null),
  remote: RemoteState.default(REMOTE_OFF),
});
export type Snapshot = z.infer<typeof Snapshot>;

/**
 * What holds back the messages of the user in `chat.waiting` of one chat, and whether `sendWaitingNow` gets them to the agent sooner.
 * A chat without one has no message that waits, or its turn is over and `sendWaiting` sends them.
 */
export const Holdup = z.object({
  chatId: id,
  /**
   * "step": it goes when what the agent does now is done. "answer": the agent waits for the user's answer to a question first.
   * "done": this agent takes no messages while it works, or what waits is from a button of a plugin, so it goes when the
   * agent is done. "puffin": Puffin itself is at work on the chat, such as bringing the work of a team together, or another
   * agent does a round for it; it goes after that.
   * "now": it is on its way.
   */
  why: z.enum(['step', 'answer', 'done', 'puffin', 'now']),
  /** `sendWaitingNow` can be called. */
  canSendNow: z.boolean(),
  /**
   * What `sendWaitingNow` would end early, to say so beside the button: a command that only reads or waits, or the helper agents
   * that are at work. Never something that writes files or that git does. Null when nothing is ended.
   */
  stops: z.enum(['command', 'helper']).nullable(),
});
export type Holdup = z.infer<typeof Holdup>;

export const Change = z.discriminatedUnion('type', [
  z.object({ type: z.literal('project'), project: Project }),
  z.object({ type: z.literal('project-removed'), projectId: id }),
  z.object({ type: z.literal('repository'), repository: Repository }),
  z.object({ type: z.literal('agent'), agent: Agent }),
  z.object({ type: z.literal('plugin'), plugin: Plugin }),
  /** One from outside is gone for good. */
  z.object({ type: z.literal('plugin-removed'), pluginId: id }),
  /** The code of a plugin has something to say. Show a notification with its name in front, once. */
  z.object({ type: z.literal('plugin-notice'), pluginId: id, text: z.string() }),
  z.object({ type: z.literal('prompt'), prompt: Prompt }),
  z.object({ type: z.literal('prompt-removed'), promptId: id }),
  /** All of them, now that something in it changed. */
  z.object({ type: z.literal('specialists'), specialists: z.array(Specialist), withSpecialists: WithSpecialists, workersMode: WorkerMode.nullable().optional() }),
  z.object({ type: z.literal('low-room'), lowRoom: LowRoom.nullable() }),
  /** All of them, now that the user changed one. */
  z.object({ type: z.literal('safeguards'), safeguards: z.array(Safeguard) }),
  /** All that the user put away in the Inbox. */
  z.object({ type: z.literal('later'), later: z.array(Later) }),
  /** For who shows the list of `listDone`. It is not in the state. */
  z.object({ type: z.literal('done'), done: Done }),
  z.object({ type: z.literal('summary'), summary: Summary }),
  /** All of it, now that something in it changed. Never a code or a token. */
  z.object({ type: z.literal('remote'), remote: RemoteState }),
  /** All that the agent of this chat left running, now that something in it changed: one more, one less, or another port. */
  z.object({ type: z.literal('programs'), chatId: id, programs: z.array(Program) }),
  z.object({ type: z.literal('chat'), chat: Chat }),
  /** With its team. */
  z.object({ type: z.literal('chat-removed'), chatId: id }),
  /** With its last turn and items, as in the snapshot, and the same of its team. */
  z.object({ type: z.literal('chat-restored'), chat: Chat, turns: z.array(Turn), items: z.array(Item).default([]), workers: z.array(Chat).default([]), tasks: z.array(Task).default([]) }),
  /** A chat of a worker. `chat.lead` says in which team. */
  z.object({ type: z.literal('worker'), chat: Chat }),
  z.object({ type: z.literal('task'), task: Task }),
  z.object({ type: z.literal('agent-message'), message: AgentMessage }),
  /** The turns from this number on are gone. With what is the last turn and result now. */
  z.object({ type: z.literal('turns-removed'), chatId: id, from: z.number(), turns: z.array(Turn), items: z.array(Item) }),
  z.object({ type: z.literal('turns-restored'), chatId: id, turns: z.array(Turn), items: z.array(Item) }),
  z.object({ type: z.literal('turn'), turn: Turn }),
  /** A new item, or a new version of one. Streamed text does not come this way. */
  z.object({ type: z.literal('item'), item: Item }),
  /** Text to add at the end of a text item. */
  z.object({ type: z.literal('text'), chatId: id, itemId: id, text: z.string() }),
]);
export type Change = z.infer<typeof Change>;

export const NumberedChange = z.object({ seq: z.number(), change: Change });
export type NumberedChange = z.infer<typeof NumberedChange>;

export const EngineMessage = z.discriminatedUnion('type', [
  /** The answer to hello. Without a snapshot, the changes since the last one the client saw follow. */
  z.object({ type: z.literal('welcome'), seq: z.number(), snapshot: Snapshot.nullable() }),
  z.object({ type: z.literal('refused'), problem: Problem }),
  z.object({ type: z.literal('pong') }),
  z.object({ type: z.literal('change'), ...NumberedChange.shape }),
  /** For a watchPlugin. Not numbered and not kept. */
  z.object({ type: z.literal('plugin'), watchId: id, value: z.unknown() }),
  /** Nothing more comes for this watchPlugin, such as when the copy it shows is gone. */
  z.object({ type: z.literal('plugin-ended'), watchId: id, problem: Problem }),
  /** One whole chat, sent after loadChat. */
  z.object({ type: z.literal('chat'), chatId: id, turns: z.array(Turn), items: z.array(Item) }),
  /** Other branches, or in another state, than the last `loadBranches` for this chat said. Not numbered and not kept: ask again without `looks`. Only for chats that some window asked about. */
  z.object({ type: z.literal('branches'), chatId: id }),
  /** All questions of plugins to agents that are open now, each time that one comes, goes or is answered. Not numbered and not kept, so that no text of them is stored. */
  z.object({ type: z.literal('plugin-asks'), asks: z.array(PluginAsk) }),
  /** All of them, each time that one of them changes, and when a window connects. Not numbered and not kept. */
  z.object({ type: z.literal('holdups'), holdups: z.array(Holdup) }),
  /** For a client from afar, after `followBrowser`. Not numbered and not kept. */
  z.object({ type: z.literal('browser'), event: FarBrowserEvent }),
  /** For a client from afar, after `followPage`. */
  z.object({ type: z.literal('picture'), ...PagePicture.shape }),
  /** Only for the app, after `serveBrowser`. */
  z.object({ type: z.literal('app-ask'), ...AppAsk.shape }),
  /** Sent after loadMessages. */
  z.object({ type: z.literal('messages'), chatId: id, messages: z.array(AgentMessage) }),
  z.object({
    type: z.literal('reply'),
    id: z.number(),
    reply: z.union([
      z.object({ ok: z.literal(true), value: z.unknown() }),
      z.object({ ok: z.literal(false), problem: Problem }),
    ]),
  }),
]);
export type EngineMessage = z.infer<typeof EngineMessage>;
