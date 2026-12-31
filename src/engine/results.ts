import { isDeepStrictEqual } from 'node:util';
import { ProblemError, toProblem, type Attachment, type ChangedRepository, type Chat, type FileDiff, type Item, type Params, type Problem, type ResultItem, type TestRun, type Turn, testsOf, visible } from '../protocol/index.ts';
import { reopenWith, settleAll } from './asks.ts';
import { freeName, nameFrom } from './branch-names.ts';
import { nameInCopy, namesOf, stillClashing } from './clashes.ts';
import { afterNewBranch, hasOfOthers, onTargets, standsOn, targetsOf, withBranches, withLast, type BranchPlace } from './chat-branches.ts';
import { HalfDoneError, type Accepted, type Copies, type Finished, type Stands, type TellSaved } from './copies.ts';
import type { PluginCommand } from './jobs.ts';
import { logFault } from './log.ts';
import { repository } from './repositories.ts';
import { newId, type Store } from './store.ts';
import { LATE, type Saved } from './take.ts';

/** Why an Accept was refused, when that is still so until the user does something. */
const LASTING = new Set<Problem['code']>(['conflict', 'outdated', 'cannot-accept', 'folder-missing', 'disk-full']);
/** How much of what the tests print is kept, in characters. */
const KEPT_OUTPUT = 20_000;
const MOST_NAMED = 10;
/** How the line begins that says where the chat goes on. The window knows it by this. */
const NEXT_MESSAGE = 'Your next message';
const STAYS_OFF = 'the hooks, allow rules and MCP servers of the project are off in this chat from now on.';
const AND = new Intl.ListFormat('en');
const LEFT_BEFORE = 'Leave out what was there before the agent began';
/** As long as the first line of a commit message should be. */
const SUBJECT = 72;

type Added = { [K in 'result' | 'step']: Omit<Extract<Item, { kind: K }>, 'id' | 'chatId' | 'turnId' | 'number' | 'createdAt'> }['result' | 'step'];

/** What the agent said that this work can be called. */
interface Proposed {
  /** By repository. */
  messages: Map<string, string>;
  branch: string | null;
}

type ResultId = Pick<Params<'acceptResult'>, 'chatId' | 'turnId' | 'itemId'>;

/** On the card it looks like a branch that moved on, with the same button: Puffin looks at the copy again. */
const UNSEEN = new ProblemError('outdated', 'There is newer work in the copy of this chat that this result does not show, because Puffin could not look at it.', 'Bring the result up to date. Then look at it again.');
const UNFINISHED = new ProblemError('cannot-accept', 'A part of this result is accepted, and the rest belongs with it. Nothing was changed.', 'Accept the rest first, or send a message. Then choose the branch.');
/** For one that was accepted in part, which only a new result can replace. */
const UNSEEN_IN_PART = new ProblemError('outdated', UNSEEN.message, 'Send a message. The next result has the rest of the work.');
/** The same for when what the copy has to become was decided, and did not get done yet. */
const UNPUT = new ProblemError('outdated', 'The copy of this chat is not as this result says yet, because Puffin could not put its files in place.', 'Bring the result up to date. Then look at it again.');
const UNPUT_IN_PART = new ProblemError('outdated', UNPUT.message, 'Send a message. Puffin tries it again first.');
const isAboutUnseen = (problem: Problem | null) => problem?.message === UNSEEN.message || problem?.message === UNPUT.message;
/** Why tests are ended when Puffin is about to change the copies itself. How they then are says nothing about the tests. */
const CHANGES = 'Puffin changes the copies';

/** Whether the card has these files already. An engine that was cut off can have kept them without telling the card. */
const isShown = (result: ResultItem, made: Finished) => {
  const about = (all: Pick<ChangedRepository, 'repositoryId' | 'files' | 'gaps' | 'clashes' | 'notes'>[]) => all.map(({ repositoryId, files, gaps, clashes = [], notes = [] }) => ({ repositoryId, files, gaps, clashes, notes }));
  return isDeepStrictEqual(about(result.repositories), about(made.repositories));
};

/** The results of chats that have their own copies: tests, Accept, throwing away, and what a rewind does to them. */
export class Results {
  /** By chat. */
  private readonly testing = new Map<string, AbortController>();
  /** By chat: over when its tests are, and it is written down how they left the copies. */
  private readonly ending = new Map<string, Promise<unknown>>();
  /** The test runs that began on copies that held what the card says. Only those tell how tests leave them. */
  private readonly ofCard = new WeakSet<AbortController>();

  constructor(
    private readonly store: Store,
    private readonly copies: Copies,
  ) {}

  get isTesting(): boolean {
    return this.testing.size > 0;
  }

  /** After a crash. Finishes or undoes what the engine itself was changing; nothing else goes on by itself. */
  async start() {
    for (const item of this.store.snapshot().items) if (item.kind === 'result') this.endTests(item.chatId);
    // One without the other was decided by an engine from before there was a look: then neither the chat nor the card knows of it.
    for (const job of this.store.jobs()) if (job.kind === 'put' && job.id === `put-${job.chatId}` && !this.store.jobs().some((one) => one.id === `look-${job.chatId}`)) this.toShow(job.chatId);
    for (const { itemId, ...outcome } of await this.copies.recover()) this.settle(itemId, outcome);
    for (const job of this.store.jobs()) {
      if (job.kind === 'late') await this.saveLate(job.itemId);
      if (job.kind === 'look') await this.carryOut(job.chatId);
    }
  }

  /** Shows what is in the copies after a turn. A turn that changed nothing leaves the result before it open. Returns whether anything is new. */
  async show(turn: Turn, { messages, branch }: Proposed, add: (item: Added) => void, isInTeam = false): Promise<boolean> {
    let made = await this.copies.finish(this.store.chat(turn.chatId)!, turn);
    if (!this.store.isOpen) return false;
    for (const { repositoryId, paths } of made.leftOut) {
      const title = `Leave out what changed in ${this.store.repository(repositoryId)!.name}`;
      const about = `This chat may only read it, so this is not in the result: ${paths.slice(0, MOST_NAMED).join(', ')}${paths.length > MOST_NAMED ? ` and ${paths.length - MOST_NAMED} more` : ''}`;
      add({ kind: 'step', action: 'other', title, detail: null, about: visible(about), note: null, helper: null, output: null, state: 'done' });
    }
    const chat = this.store.chat(turn.chatId)!;
    this.putKept(chat, made);
    for (const { repositoryId, names } of made.branches) {
      const title = `Keep commits on ${names.join(', ')} in the copy`;
      const about = `The agent made them in its copy of ${this.store.repository(repositoryId)!.name}. Your own ${names.length === 1 ? 'branch did' : 'branches did'} not change, and Accept does not bring them. Ask the agent to push or merge them when you want them. Puffin keeps them, also when this chat is removed.`;
      add({ kind: 'step', action: 'other', title: visible(title), detail: null, about: visible(about), note: null, helper: null, output: null, state: 'done' });
    }
    if (isInTeam) {
      this.setSeen(turn.chatId);
      return made.isNew; // The result comes when the team is done, and has all of it.
    }
    const last = this.last(turn.chatId);
    const before = last?.state === 'open' || last?.state === 'partly-accepted' ? last : undefined;
    /** What the card still offers: of one that is accepted in part, the rest. */
    const offered = before && { ...before, repositories: before.repositories.filter(({ accepted }) => !accepted) };
    const messageOf = ({ repositoryId, message }: Finished['repositories'][number]) =>
      messages.get(repositoryId) ?? message ?? (before?.repositories.find((one) => one.repositoryId === repositoryId && !one.accepted)?.message || this.subjectFor(turn));
    // The work of before is in it too, so its name is still about this.
    const named = { ...((branch ?? before?.branch) && { branch: branch ?? before!.branch }) };
    const toCards = () => made.repositories.map((one) => ({ ...one, message: messageOf(one), tests: null, accepted: null }));
    let repositories = toCards();
    /** Once in a chat, when no card says it: what the agent did there would seem to be gone. */
    const sayLeft = (cards: { repositoryId: string }[]) => {
      for (const { repositoryId, notes } of made.unsaid ?? []) {
        if (cards.some((one) => one.repositoryId === repositoryId)) continue;
        const title = `${LEFT_BEFORE}${chat.repositories.length > 1 ? ` in ${this.store.repository(repositoryId)!.name}` : ''}`;
        add({ kind: 'step', action: 'other', title, detail: null, about: notes.join(' '), note: null, helper: null, output: null, state: 'done' });
      }
    };
    // From here on nobody looks again, so that is stored in one step with what the card says.
    // One that is accepted in part and says that it lacks work says too that the next result has it.
    const canStay = before?.state === 'open' || (before?.state === 'partly-accepted' && !isAboutUnseen(before.problem) && !this.isBehind(turn.chatId));
    // With copies that are as the tests left them, nothing needs to be left: the tests can have taken all of it away.
    if (canStay && (made.isAsTested || (repositories.length && !made.isNew && isShown(offered!, made)))) {
      const isOutOfDate = before.state === 'open' && isAboutUnseen(before.problem);
      this.store.write(() => {
        sayLeft([]);
        this.setSeen(turn.chatId);
        if (messages.size || isOutOfDate) this.store.putItem({ ...before, problem: isOutOfDate ? this.troubleOf(before) : before.problem, repositories: before.repositories.map((one) => ({ ...one, message: (!one.accepted && messages.get(one.repositoryId)) || one.message })), ...named });
      });
      await this.markSaid(chat, turn, made);
      return false;
    }
    const hasAccept = before && this.store.jobs().some((job) => job.kind === 'accept' && job.id === before.id);
    if (hasAccept) {
      // An Accept of it that is not finished ends here: what is in stays in, and nothing more of it comes.
      this.store.putItem({ ...before, state: 'replaced', problem: null });
      if (await this.finishAccepts(turn.chatId)) {
        // The copies went on from there, so there is less to accept, or something to take out again.
        made = await this.copies.finish(this.store.chat(turn.chatId)!, turn);
        repositories = toCards();
      }
      if (!this.store.isOpen) return false;
    }
    this.store.write(() => {
      this.setSeen(turn.chatId);
      if (before && !hasAccept) this.store.putItem({ ...before, state: 'replaced', problem: null });
      sayLeft(repositories);
      // The user has nothing to decide about work that Puffin sends by itself.
      if (repositories.length) add({ kind: 'result', repositories, state: chat.byItself ? 'shown' : 'open', problem: this.clashIn(repositories), canBringBack: false, ...named });
    });
    // When the engine dies before this, the chat says it once more.
    await this.markSaid(chat, turn, made);
    return made.isNew;
  }

  private async markSaid(chat: Chat, turn: Turn, { unsaid = [] }: Finished) {
    // Then it is said once more, and that is no reason to lose the result.
    await this.copies.markSaid(chat, turn, unsaid).catch((error: unknown) => logFault('remembering what a chat said about files that its result leaves out', error));
  }

  /** What the last turn said about files that it leaves out and that no card names. */
  leftIn(chatId: string): string | null {
    const turn = this.store.lastTurn(chatId);
    const step = turn && this.store.itemsOfTurn(turn.id).findLast((item) => item.kind === 'step' && item.title.startsWith(LEFT_BEFORE));
    return step?.kind === 'step' ? (step.about ?? null) : null;
  }

  /** Names the other branches of the copies with the chat. */
  private putKept(chat: Chat, { kept }: Finished) {
    const keptIn = (id: string) => kept.find(({ repositoryId }) => repositoryId === id)?.kept;
    const repositories = chat.repositories.map((one) => (one.worktree && keptIn(one.repositoryId) ? { ...one, worktree: { ...one.worktree, kept: keptIn(one.repositoryId)! } } : one));
    if (!isDeepStrictEqual(repositories, chat.repositories)) this.store.putChat({ ...chat, repositories });
  }

  /** Why these cannot be accepted yet, before anyone tries. */
  private clashIn(repositories: Pick<ChangedRepository, 'repositoryId' | 'clashes'>[]): Problem | null {
    const paths = repositories.flatMap(({ repositoryId, clashes }) => (clashes ?? []).map((path) => (repositories.length > 1 ? `${repository(this.store, repositoryId).name}: ${path}` : path)));
    return paths.length ? stillClashing(paths).problem : null;
  }

  /** A turn has work that Puffin could not look at, and has not seen since. One look shows the work of all turns. */
  private isBehind(chatId: string): boolean {
    return this.store.turns(chatId).some(({ isUnseen }) => isUnseen);
  }

  private setSeen(chatId: string) {
    for (const turn of this.store.turns(chatId)) if (turn.isUnseen) this.store.putTurn({ ...turn, isUnseen: false });
    this.store.removeJob(`look-${chatId}`);
  }

  /** Something comes into the copies that nobody looked at yet. */
  markUnseen(chatId: string) {
    this.store.write(() => {
      this.store.putTurn({ ...this.store.lastTurn(chatId)!, isUnseen: true });
      this.toShow(chatId);
      this.tellUnseen(chatId);
    });
  }

  /** Lets the last result say that it does not have everything. */
  tellUnseen(chatId: string) {
    const result = this.last(chatId);
    if (result?.state === 'open') this.store.putItem({ ...result, problem: this.troubleOf(result) });
    if (result?.state === 'partly-accepted') this.store.putItem({ ...result, problem: UNSEEN_IN_PART.problem });
  }

  private troubleOf({ chatId, repositories }: Pick<ResultItem, 'chatId' | 'repositories'>): Problem | null {
    return this.isBehind(chatId) ? UNSEEN.problem : this.clashIn(repositories);
  }

  /**
   * For when the agent proposes no commit message: what the user asked last, or the title of the chat. A turn that a
   * team, a watch or a plugin began has their words where else those of the user are, and nobody wrote them for a commit.
   * Empty in a chat that Puffin runs by itself, because the user asked nothing there.
   */
  private subjectFor(turn: Turn): string {
    const chat = this.store.chat(turn.chatId)!;
    if (chat.byItself) return '';
    let files: Attachment[] = [];
    for (const { id, number, startedBy = 'user' } of this.store.turns(chat.id).reverse()) {
      if (number > turn.number || startedBy !== 'user') continue;
      const asked = this.store.itemsOfTurn(id).find((item) => item.kind === 'text' && item.from === 'user');
      if (asked?.kind === 'text' && asked.text.trim()) return subjectFrom(asked.text);
      if (asked?.kind === 'text' && asked.files?.length) files = asked.files;
    }
    // The chat has its title from the first file, unless the user gave it another. That name can be private.
    if (files.length && chat.title === titleFrom(files[0]!.name)) return files.length === 1 ? 'Work on the added file' : 'Work on the added files';
    return subjectFrom(chat.title);
  }

  /** Runs the tests of the repositories in the open result, unless they already ran. `isAsCard`: the copies hold what it says, and nothing else. */
  test(chatId: string, isAsCard = false) {
    const result = this.open(chatId);
    const copies = this.store.chat(chatId)?.repositories;
    if (!result || !copies || result.repositories.some(({ clashes }) => clashes?.length)) return;
    const runs = result.repositories.flatMap(({ repositoryId, tests }) => {
      const command = this.store.repository(repositoryId)?.test;
      const copy = copies.find((one) => one.repositoryId === repositoryId)?.worktree;
      return command && copy && (!tests || tests.state === 'stopped') ? [{ repositoryId, command, copy, inSandbox: this.store.repository(repositoryId)!.sandbox }] : [];
    });
    if (!runs.length) return;
    const stop = new AbortController();
    this.testing.set(chatId, stop);
    if (isAsCard) this.ofCard.add(stop);
    this.store.write(() => {
      for (const { repositoryId, command } of runs) this.putTests(result.id, repositoryId, { command, state: 'running', output: '' });
    });
    let left = runs.length;
    const each = runs.map(async ({ repositoryId, command, copy, inSandbox }) => {
      const { hasWorked, output } = await this.copies.run(copy, command, inSandbox, stop.signal).catch((error: unknown) => {
        if (!stop.signal.aborted) logFault('running the tests', error);
        return { hasWorked: false, output: 'The command could not be run.' };
      });
      const hasEnded = !stop.signal.aborted;
      // With the last one, and in one step with what it says, so that the card is whole when it says that the tests are done.
      const asTested = --left === 0 && this.ofCard.has(stop) && stop.signal.reason !== CHANGES && this.store.isOpen ? await this.copies.trees(this.store.chat(chatId)!) : null;
      // Puffin can have begun to change the copies meanwhile. The card can be another one by now.
      if (!this.store.isOpen || stop.signal.reason === CHANGES) return;
      this.store.write(() => {
        if (hasEnded) this.putTests(result.id, repositoryId, { command, state: hasWorked ? 'passed' : 'failed', output: output.slice(-KEPT_OUTPUT) });
        const item = asTested && this.store.item(result.id);
        if (item && item.kind === 'result') this.store.putItem({ ...item, asTested });
      });
    });
    const ended = Promise.allSettled(each).then((ends) => {
      if (this.testing.get(chatId) === stop) this.testing.delete(chatId);
      if (this.ending.get(chatId) === ended) this.ending.delete(chatId);
      for (const end of ends) if (end.status === 'rejected') logFault('storing the tests', end.reason);
    });
    this.ending.set(chatId, ended);
  }

  /** Waits for tests that were ended. Until then they can write in the copies. */
  async testsOver(chatId: string): Promise<void> {
    await this.ending.get(chatId);
  }

  private putTests(id: string, repositoryId: string, tests: TestRun) {
    const now = this.store.item(id);
    if (now?.kind === 'result') this.store.putItem({ ...now, repositories: now.repositories.map((one) => (one.repositoryId === repositoryId ? { ...one, tests } : one)) });
  }

  /** Before the chat goes on. When it does not work, the next result has all of the work, and the next message or start finishes or undoes the rest. Returns whether there was any. */
  async finishAccepts(chatId: string): Promise<boolean> {
    try {
      const ended = await this.copies.finishAccepts(this.store.chat(chatId)!);
      for (const { itemId, ...outcome } of ended) this.settle(itemId, outcome);
      return ended.length > 0;
    } catch (error) {
      logFault('finishing an Accept', error);
      return false;
    }
  }

  private isTestingCard(chatId: string): boolean {
    const run = this.testing.get(chatId);
    return run !== undefined && this.ofCard.has(run);
  }

  /** From here on the copies may change. `isByPuffin`: Puffin itself changes them, and not only an agent that begins. */
  endTests(chatId: string, isByPuffin = true) {
    this.testing.get(chatId)?.abort(isByPuffin ? CHANGES : undefined);
    this.testing.delete(chatId);
    const result = this.last(chatId);
    if (!result || testsOf(result) !== 'running') return;
    const stopped = (one: ChangedRepository) => (one.tests?.state === 'running' ? { ...one, tests: { ...one.tests, state: 'stopped' as const } } : one);
    this.store.putItem({ ...result, repositories: result.repositories.map(stopped) });
  }

  /** The agent goes on, so what was thrown away stays away. */
  goOn(chatId: string) {
    this.endTests(chatId, false);
    const result = this.last(chatId);
    if (result?.canBringBack) this.store.putItem({ ...result, canBringBack: false });
  }

  async diff({ repositoryId, path, ...id }: Params<'loadDiff'>): Promise<FileDiff> {
    const result = this.find(id);
    if (result.state === 'shown' && !this.store.chat(id.chatId)?.byItself) throw new ProblemError('invalid', 'This chat works in the folder itself, so the lines are not kept.');
    const changed = result.repositories.find((one) => one.repositoryId === repositoryId);
    if (!changed?.files.some((file) => file.path === path)) throw new ProblemError('not-found', `${path} is not in this result.`);
    return this.copies.diff(this.store.chat(id.chatId)!, result, repositoryId, path);
  }

  /** For the form of a new branch. What the agent proposed counts when it can be a name, and is free in every repository. */
  async nameBranch(id: ResultId): Promise<string> {
    const { branch, repositories, chatId } = this.find(id);
    const known = await this.copies.knownNames(this.find(id)).catch((error: unknown) => {
      logFault('looking which branches there are', error); // Accept says what is wrong, when it still is.
      return [];
    });
    return freeName([...(branch ? [branch] : []), ...repositories.map(({ message }) => nameFrom(message)), nameFrom(this.store.chat(chatId)!.title)], known);
  }

  async accept({ messages = [], newBranch: asked, buildsOn, ...id }: Params<'acceptResult'>) {
    const newBranch = asked?.normalize('NFC'); // As git writes it down.
    const before = this.find(id);
    const known = before.state === 'partly-accepted' ? before : this.findOpen(id);
    this.checkWish(known, messages, newBranch);
    const result = { ...known, repositories: known.repositories.map((one) => (one.accepted ? one : { ...one, message: messages.find(({ repositoryId }) => repositoryId === one.repositoryId)?.message ?? one.message })) };
    const isPut = this.isPut(id.chatId) && known.problem?.message !== UNPUT.message;
    if (this.isBehind(id.chatId) || isAboutUnseen(known.problem) || this.store.jobs().some((job) => job.kind === 'look' && job.chatId === id.chatId)) throw known.state === 'open' ? (isPut ? UNSEEN : UNPUT) : isPut ? UNSEEN_IN_PART : UNPUT_IN_PART;
    const clash = this.clashIn(known.repositories.filter(({ accepted }) => !accepted));
    if (clash) throw new ProblemError(clash.code, clash.message, clash.fix);
    if (messages.length) this.store.putItem(result); // What the user wrote stays, also when it cannot be accepted now.
    const { accepted, problem } = await this.copies.accept(withBranches(this.store, this.store.chat(id.chatId)!), result, newBranch, buildsOn).catch((error: unknown) => {
      const problem = toProblem(error);
      try {
        if (error instanceof HalfDoneError) this.store.putItem(known); // With the messages that its commits have.
        else if (result.state === 'open' && LASTING.has(problem.code)) this.store.putItem({ ...this.find(id), problem });
      } catch (fault) {
        logFault('keeping why an Accept was refused', fault); // Such as with a full disk. The user still hears why.
      }
      throw error;
    });
    this.endTests(id.chatId);
    this.settle(result.id, { accepted, problem });
    setTimeout(() => void this.saveLate(result.id), LATE).unref();
  }

  /** What cannot be done as it is asked is refused: nothing is left out or done another way without a word. */
  private checkWish({ chatId, repositories }: ResultItem, messages: { repositoryId: string }[], newBranch: string | undefined) {
    const nameOf = (one: { repositoryId: string }) => repository(this.store, one.repositoryId).name;
    for (const { repositoryId } of messages) {
      const about = repositories.find((one) => one.repositoryId === repositoryId);
      if (!about) throw new ProblemError('not-found', 'There is a commit message for a repository that is not in this result. Nothing was changed.');
      if (about.accepted) throw new ProblemError('invalid', `The work in ${nameOf(about)} is accepted already, so its commit message stays as it is. Nothing was changed.`, 'Accept the rest without a message for that one.');
    }
    const first = repositories.find(({ accepted }) => accepted);
    if (!first?.accepted) return;
    const { branch, isNewBranch } = first.accepted;
    if ((isNewBranch ? branch : undefined) === newBranch) return;
    const rest = repositories.filter(({ accepted }) => !accepted);
    const targetOf = ({ repositoryId }: ChangedRepository) => this.store.chat(chatId)!.repositories.find((one) => one.repositoryId === repositoryId)?.worktree?.target ?? 'the branch that your folder is on';
    const into = isNewBranch ? `a new branch ${branch} too` : rest.map((one) => `${targetOf(one)} in ${nameOf(one)}`).join(' and ');
    throw new ProblemError('invalid', `The work in ${nameOf(first)} is in ${isNewBranch ? 'the new branch ' : ''}${branch} already, and the rest belongs with it. Nothing was changed.`, `Accept the rest into ${into}.`);
  }

  /** A program can hold a file open that Accept replaced, and write in the old one after that. */
  private async saveLate(itemId: string) {
    if (!this.store.isOpen) return;
    await this.copies.lateSaves(itemId, this.tellSaved).catch((error: unknown) => logFault('looking for what was saved during an Accept', error)); // The next start tries it again.
  }

  /** Names it with the result. A chat that is gone has no place for it; then it is only in the list of what is kept. */
  readonly tellSaved: TellSaved = (itemId, repositoryId, saved) => {
    const now = this.store.item(itemId);
    if (now?.kind !== 'result') return;
    this.store.putItem({ ...now, repositories: now.repositories.map((one) => (one.accepted && one.repositoryId === repositoryId ? { ...one, accepted: { ...one.accepted, saved: withNew(one.accepted.saved, saved) } } : one)) });
  };

  /** Stores how an Accept ended. */
  private settle(itemId: string, { accepted, problem }: { accepted: Accepted[]; problem: Problem | null }) {
    const now = this.store.item(itemId);
    if (now?.kind !== 'result') return;
    const repositories = now.repositories.map((one) => {
      const done = accepted.find(({ repositoryId }) => repositoryId === one.repositoryId);
      if (!done || one.accepted) return one; // It can say more by now than the Accept knew.
      const { commit, branch, newer, isElsewhere, saved, isNewBranch } = done;
      return { ...one, ...(done.note && { notes: [...(one.notes ?? []), done.note] }), accepted: { commit, branch, newer, isElsewhere, saved, isNewBranch } };
    });
    const clashing = accepted.flatMap((one) => (now.repositories.some(({ repositoryId, accepted: isKnown }) => repositoryId === one.repositoryId && !isKnown) ? (one.clashing ?? []) : []));
    this.store.write(() => {
      const chat = this.store.chat(now.chatId)!;
      const messageOf = (id: string) => now.repositories.find(({ repositoryId }) => repositoryId === id)?.message || chat.title;
      const next = withLast(afterNewBranch(chat, accepted), accepted.map(({ repositoryId, branch }) => ({ repositoryId, branch, title: visible(messageOf(repositoryId).split('\n')[0]!) })));
      if (!isDeepStrictEqual(next, chat)) this.store.putChat(next);
      // Nothing else says so before the next result.
      if (clashing.length) this.addStep(now.chatId, 'Go on from what was accepted', `What changed in the copy after this result clashes with what is on your branch now, in ${namesOf(clashing)}. Your branch and your folder are in order. Ask the agent to solve it when you go on.`);
      // The chat went on without it, so the rest of it is over.
      if (now.state === 'replaced') {
        this.store.putItem({ ...now, repositories, ...(repositories.every(({ accepted }) => accepted) && { state: 'accepted' as const, acceptedAt: Date.now() }) });
        if (problem) this.addStep(now.chatId, 'End an earlier Accept', `${problem.message} The chat went on since then, so the rest of that result does not come in any more.`);
        if (this.store.chat(now.chatId)?.removedAt === null) this.toShow(now.chatId);
      } else {
        this.store.putItem({ ...now, repositories, problem, ...(problem ? { state: 'partly-accepted' } : { state: 'accepted', acceptedAt: Date.now() }) });
        if (!problem) settleAll(this.store, now.chatId, 'accepted');
      }
      if (!problem || now.state === 'replaced') this.store.removeJob(itemId);
    });
  }

  /** Puts the copies on other branches, with the work that is not accepted yet. Returns the branches without which it cannot be there. */
  async chooseBranch(chatId: string, places: BranchPlace[]): Promise<string[]> {
    if (this.store.jobs().some((job) => job.kind === 'look' && job.chatId === chatId) && !(await this.carryOut(chatId)).isPut) throw UNPUT;
    const last = this.last(chatId);
    if (this.isBehind(chatId)) throw UNSEEN;
    if (last?.state === 'partly-accepted') throw UNFINISHED;
    let isMoved = false;
    const isAsCard = this.isTestingCard(chatId);
    const buildsOn = await this.change(chatId, () => this.copies.stand(withBranches(this.store, this.store.chat(chatId)!), places, (to) => {
      isMoved = true;
      const chat = this.store.chat(chatId)!;
      // What was thrown away belongs where it was.
      if (last?.canBringBack && !last.targets) this.store.putItem({ ...last, targets: targetsOf(chat) });
      this.store.putChat(standsOn(withBranches(this.store, chat), to));
      this.tellWhere(chatId, to, last?.state === 'open');
      this.toShow(chatId);
    }));
    // Nothing that it would look at changed.
    if (isMoved) await this.carryOut(chatId);
    else this.test(chatId, isAsCard);
    return buildsOn;
  }

  /** One line for all repositories, until the next message. It takes the place of the one from before. */
  private tellWhere(chatId: string, to: Stands[], hasOpen: boolean) {
    const { repositories } = this.store.chat(chatId)!;
    const now = repositories.flatMap(({ worktree, branches }) => (worktree?.target ? [{ name: worktree.target, isOfChat: branches?.some(({ name }) => name === worktree.target) ?? false }] : []));
    const own = now.filter(({ isOfChat }) => isOfChat);
    const names = AND.format(new Set((own.length ? own : now).map(({ name }) => name)));
    const turn = this.store.lastTurn(chatId);
    const before = turn && this.store.itemsOfTurn(turn.id).findLast((item) => item.kind === 'step' && item.about !== undefined && item.title.startsWith(NEXT_MESSAGE));
    const ahead = [...new Set(to.filter(({ onRemote }) => onRemote).map(({ branch }) => branch))];
    const isOff = repositories.some(hasOfOthers);
    const wasOff = before?.kind === 'step' && before.about!.includes(STAYS_OFF);
    const about = [
      hasOpen && 'The result that you have not accepted yet came along.',
      ahead.length > 0 && `The copy is on the newest commits of ${AND.format(ahead)} on the remote, which your own branch does not have yet.`,
      to.some(({ asKnown }) => asKnown) && 'Puffin could not reach the remote, so it can have newer commits than those that this computer knew.',
      isOff && (ahead.length > 0 || wasOff) && `Others can have pushed to the remote, so ${STAYS_OFF}`,
    ].filter(Boolean).join(' ');
    this.addStep(chatId, `${NEXT_MESSAGE} ${own.length ? 'goes on with' : 'starts from'} ${names}`, about, null, before);
  }

  /** Puts the work on the branch as it is now. Returns what the agent has to solve; without that the result itself shows what it became. */
  async update(id: ResultId): Promise<string | null> {
    const open = this.findOpen(id);
    // First the user sees what is in it.
    if (this.isBehind(id.chatId) || isAboutUnseen(open.problem)) {
      await this.change(id.chatId, () => this.refresh(id, 'engine'));
      this.test(id.chatId, true);
      return null;
    }
    const clashes = await this.change(id.chatId, (chat) => this.copies.update(chat, () => this.toShow(id.chatId)));
    const { isPut } = await this.carryOut(id.chatId);
    if (!isPut || !clashes.length) return null;
    const named = (hasMarkers: boolean) => clashes.filter((one) => one.hasMarkers === hasMarkers).map(({ path }) => nameInCopy(path)).join(', ');
    const [marked, others] = [named(true), named(false)];
    return [
      marked && `Newer commits change the same lines as your work, in ${marked}. They are in your copy now, with conflict markers. Solve the conflicts so that both changes keep working.`,
      others && `${marked ? 'These clash too' : 'Newer commits clash with your work'}, and cannot have conflict markers: ${others}. Such a file is binary, or one side deleted, renamed or added it. Look at what both sides did, then change or delete the file so that both keep working. When one is right as it is, leave it and say so: then the user can say that it is solved.`,
    ].filter(Boolean).join('\n\n');
  }

  /** Lets the open result show what is in the copies now. */
  private async refresh(id: ResultId, by: 'engine' | 'user') {
    const chat = this.store.chat(id.chatId)!;
    const made = await this.copies.finish(chat, this.store.turns(id.chatId).find((turn) => turn.id === id.turnId)!, by).catch((error: unknown) => {
      // The copy can hold something else by now than the result shows.
      if (!(error instanceof ProblemError) && this.store.isOpen) this.store.putItem({ ...this.find(id), problem: (this.isPut(id.chatId) ? UNSEEN : UNPUT).problem, asTested: undefined });
      throw error;
    });
    // In one step: otherwise nobody looks again after a crash in between, and the card stays as it was.
    this.store.write(() => {
      this.setSeen(id.chatId);
      this.putKept(chat, made);
      this.putCard(this.find(id), made, by);
    });
  }

  private putCard(result: ResultItem, made: Finished, by: 'engine' | 'user') {
    if (by === 'engine' && (made.isAsTested || (!made.isNew && isShown(result, made)))) {
      this.store.putItem({ ...result, problem: this.clashIn(result.repositories) }); // With its tests, which are still true.
      return;
    }
    const messageOf = (repositoryId: string) => result.repositories.find((one) => one.repositoryId === repositoryId)?.message;
    const repositories = made.repositories.map((one) => ({ ...one, message: messageOf(one.repositoryId) ?? one.message ?? '', tests: null, accepted: null }));
    // Nothing changed in why an Accept was refused, when the copy only has what the user did.
    const before = by === 'user' && !this.clashIn(result.repositories) && !isAboutUnseen(result.problem) ? result.problem : null;
    // With nothing left, the branch has all of it already.
    // How the tests left the copies was for what the card said until now.
    this.store.putItem({ ...result, problem: this.clashIn(repositories) ?? before, asTested: undefined, ...(repositories.length ? { repositories } : { state: 'replaced' }) });
  }

  /** After someone changed the copies by hand. */
  async lookAgain(id: ResultId) {
    this.findOpen(id);
    await this.change(id.chatId, () => this.refresh(id, 'user'));
    this.test(id.chatId, true);
  }

  async throwAway(id: ResultId) {
    const result = this.findOpen(id);
    await this.change(id.chatId, (chat) => this.copies.throwAway(chat, result, (isWhole) => {
      if (isWhole) this.setSeen(id.chatId); // What nobody could see is not in the copy any more.
      this.store.write(() => {
        this.store.putItem({ ...this.find(id), state: 'thrown-away', canBringBack: true });
        settleAll(this.store, id.chatId, 'thrown-away');
        const chat = this.store.chat(id.chatId)!;
        if (chat.goesOn) this.store.putChat({ ...chat, goesOn: undefined }); // Nobody wants more of it by itself.
      });
      this.toShow(id.chatId, { isClean: true });
    }));
    await this.carryOut(id.chatId);
  }

  async bringBack(id: ResultId) {
    const result = this.find(id);
    if (!result.canBringBack) throw new ProblemError('too-late', 'Work went on after this was thrown away, so it cannot be brought back.');
    const before = await this.change(id.chatId, (chat) => this.copies.bringBack(chat, result, () => {
      this.store.write(() => {
        this.store.putItem({ ...this.find(id), state: 'open', problem: this.troubleOf(result), canBringBack: false, targets: undefined });
        this.store.putChat(onTargets(this.store.chat(id.chatId)!, result.targets));
        reopenWith(this.store, id.chatId, result.id);
      });
      this.toShow(id.chatId);
    }));
    const { saved } = await this.carryOut(id.chatId);
    return { saved: [...before, ...saved] };
  }

  /** `also` stores what else goes away with these turns, in the same step. */
  async rewind(chatId: string, turn: Turn, also: (now: number) => void) {
    // Its own moment, by which it can be undone.
    const now = Math.max(Date.now(), (this.store.chat(chatId)!.rewoundAt ?? 0) + 1);
    await this.change(chatId, (chat) => this.copies.rewind(chat, turn, now, () => {
      const asIs = this.store.chat(chatId)!; // As it is by now: its team can have ended meanwhile.
      this.store.putChat({ ...onTargets(asIs, turn.targets), rewoundAt: now, rewoundTargets: targetsOf(asIs) });
      this.store.removeTurns(chatId, turn.number, now);
      also(now);
      // The agent forgets what is taken away.
      this.store.keepSession(chatId, chatId);
      const before = this.store.keptSession(turn.id);
      if (before !== undefined) this.store.setSession(chatId, before, true);
      this.store.bringPromptBack(turn.id, chatId);
      // The result before it holds everything again.
      const last = this.last(chatId);
      if (last?.state === 'replaced' || (last?.state === 'open' && (isAboutUnseen(last.problem) || this.isBehind(chatId)))) this.store.putItem({ ...last, state: 'open', problem: this.troubleOf(last) });
      if (last?.state === 'partly-accepted' && isAboutUnseen(last.problem) && !this.isBehind(chatId)) this.store.putItem({ ...last, problem: null });
      this.toShow(chatId);
    }));
    const { isPut } = await this.carryOut(chatId);
    // Without a turn there is no place in the chat that can say it.
    if (!isPut && this.store.isOpen && !this.store.lastTurn(chatId)) throw new ProblemError('outdated', 'The chat is rewound, but Puffin could not put the files in its copy back yet.', 'Send a message. Puffin tries it again first.');
  }

  async undoRewind(chatId: string, also: (rewoundAt: number) => void) {
    const { rewoundAt } = this.store.chat(chatId)!;
    if (rewoundAt === null) throw new ProblemError('too-late', 'There is nothing to bring back any more.');
    const first = await this.change(chatId, (chat) => this.copies.undoRewind(chat, () => {
      const before = this.open(chatId);
      const asIs = this.store.chat(chatId)!;
      this.store.putChat({ ...onTargets(asIs, asIs.rewoundTargets), rewoundAt: null, rewoundTargets: undefined });
      this.store.restoreTurns(chatId, rewoundAt);
      also(rewoundAt);
      this.store.setSession(chatId, this.store.keptSession(chatId) ?? null, true);
      this.store.bringPromptBack(chatId, chatId);
      if (before && this.last(chatId)!.id !== before.id) this.store.putItem({ ...before, state: 'replaced', problem: null });
      if (this.isBehind(chatId)) this.tellUnseen(chatId);
      this.toShow(chatId);
    }));
    const { saved } = await this.carryOut(chatId);
    return { saved: [...first, ...saved] };
  }

  /** Everything but an Accept that changes a result or the copies goes through here. When it is refused, everything is as it was. */
  private async change<T>(chatId: string, work: (chat: Chat) => Promise<T>): Promise<T> {
    await this.copies.checkFinished(this.store.chat(chatId)!);
    const isAsCard = this.isTestingCard(chatId); // Then so are the tests that begin again.
    this.endTests(chatId);
    try {
      return await work(this.store.chat(chatId)!);
    } catch (error) {
      if (this.store.isOpen) this.test(chatId, isAsCard);
      throw error;
    }
  }

  /** Written down together with what changes the copies, so that the next engine does it when this one cannot any more. */
  private toShow(chatId: string, { isClean = false, command }: { isClean?: boolean; command?: PluginCommand } = {}) {
    this.store.putJob({ kind: 'look', id: `look-${chatId}`, chatId, ...(isClean && { isClean }), ...(command && { command }) });
  }

  /**
   * Runs a command of a plugin in the copies, and shows what came of it: that is not work of the agent, and else
   * Accept would leave it out without a word. `run` returns its answer and what it changed, or null when nobody could look.
   */
  async withCommand<T>(chatId: string, command: PluginCommand, run: () => Promise<{ answer: T; changed: string[] | null }>): Promise<T> {
    if (this.store.jobs().some((job) => job.kind === 'look' && job.chatId === chatId) && !(await this.carryOut(chatId)).isPut) throw UNPUT;
    return this.change(chatId, async () => {
      this.toShow(chatId, { command }); // Until the look, nothing can be accepted. The next engine does it when this one ends.
      let changed: string[] | null = null;
      try {
        const done = await run();
        ({ changed } = done);
        return done.answer;
      } finally {
        if (this.store.isOpen) await this.showAgain(chatId, changed);
      }
    });
  }

  private isPut(chatId: string): boolean {
    return !this.store.jobs().some((job) => job.kind === 'put' && job.chatId === chatId);
  }

  /** Does what was decided for the copies, and lets the card show what is in them. When it does not work, the card says so, and what needs the copies next tries it again. */
  private async carryOut(chatId: string): Promise<{ isPut: boolean; saved: Saved[] }> {
    const chat = this.store.chat(chatId);
    if (!chat) return { isPut: false, saved: [] };
    try {
      const saved = await this.copies.finishPut(chat).catch((error: unknown) => {
        logFault('putting files in the copies, which is tried again', error); // Something may just have been in the way.
        return this.copies.finishPut(chat);
      });
      await this.showAgain(chatId);
      return { isPut: true, saved };
    } catch (error) {
      if (!this.store.isOpen) return { isPut: false, saved: [] };
      logFault('putting files in the copies', error);
      const last = this.last(chatId);
      if (last?.state === 'open' || last?.state === 'partly-accepted') this.store.putItem({ ...last, problem: (last.state === 'open' ? UNPUT : UNPUT_IN_PART).problem, asTested: undefined });
      else this.tellHidden(chatId, 'Puffin could not put the files in the copy as they belong with this chat now. Your next message does that first.', false);
      return { isPut: false, saved: [] };
    }
  }

  /**
   * Lets the card show what is in the copies, after Puffin put something else in them: work of a turn that
   * nobody could look at then, or of the user, can be in it. When this look fails, the card says so. `changed` is
   * what a command of a plugin changed, or null when that is not known.
   */
  private async showAgain(chatId: string, changed: string[] | null = null) {
    const result = this.open(chatId);
    const id = result && { chatId, turnId: result.turnId, itemId: result.id };
    const [job] = this.store.jobs().filter((one) => one.kind === 'look' && one.chatId === chatId);
    const { isClean, command } = job?.kind === 'look' ? job : {};
    if (command && changed?.length !== 0) this.tellCommand(chatId, command, changed, id !== undefined);
    let isAsCard = false;
    try {
      if (id) {
        await this.refresh(id, 'engine');
        isAsCard = true;
      } else if (isClean) this.setSeen(chatId);
      else if (command && changed?.length !== 0 && this.last(chatId)?.state === 'partly-accepted') this.markUnseen(chatId);
      else if (await this.hasHidden(chatId)) this.tellHidden(chatId, 'There is work in the copy of this chat that no result shows. Send a message. The next result has all of it.');
    } catch (error) {
      logFault('looking what is in the copies now', error);
      if (!this.store.isOpen) return;
      if (id) this.store.putItem({ ...this.find(id), problem: UNSEEN.problem });
      else this.tellHidden(chatId, 'Puffin could not look at the copy of this chat, so there can be work in it that no result shows. Send a message. The next result has all of it.');
    }
    if (!this.store.isOpen) return;
    this.store.removeJob(`look-${chatId}`);
    this.test(chatId, isAsCard);
  }

  /** Whether there is work without a card. */
  private async hasHidden(chatId: string): Promise<boolean> {
    const turn = this.store.lastTurn(chatId);
    if (!turn || this.last(chatId)?.state === 'partly-accepted') return false;
    // Under another name, because the files of the result of this turn stay as they are.
    const { repositories } = await this.copies.finish(this.store.chat(chatId)!, { ...turn, id: `${turn.id}-now` }, 'engine');
    return repositories.length > 0 && this.store.isOpen;
  }

  /** Before the look, so that it is said also when that fails. */
  private tellCommand(chatId: string, { plugin, text, repository: name }: PluginCommand, changed: string[] | null, hasCard: boolean) {
    const where = hasCard ? 'The result has it now' : 'The next result has it';
    const at = name ? `the copy of ${name} in this chat` : 'the copy of this chat';
    const names = changed && `${changed.slice(0, MOST_NAMED).join(', ')}${changed.length > MOST_NAMED ? ` and ${changed.length - MOST_NAMED} more` : ''}`;
    const about = names ? `This command of the plugin ${plugin}, and not the agent, changed ${names} in ${at}. ${where}.` : `This command of the plugin ${plugin} was broken off, or Puffin could not look at what it did. ${where}, if it changed something in ${at}.`;
    this.addStep(chatId, `Run a command of the plugin ${plugin}`, about, text);
  }

  /** Without an open card nothing can be accepted. */
  private tellHidden(chatId: string, what: string, isAboutLook = true) {
    const turn = this.store.lastTurn(chatId);
    if (!turn) return;
    if (!turn.isUnseen) this.store.putTurn({ ...turn, isUnseen: true });
    if (isAboutLook && turn.isUnseen && turn.problem) return; // It says it itself.
    if (this.store.itemsOfTurn(turn.id).some((item) => item.kind === 'step' && item.about === what)) return; // Each start tries it again.
    this.addStep(chatId, 'Look at what is in the copy', what);
  }

  /** Says in the last turn what Puffin did by itself. */
  private addStep(chatId: string, title: string, about: string, command: string | null = null, instead?: Item) {
    const turn = this.store.lastTurn(chatId);
    if (turn) this.store.putItem({ id: instead?.id ?? newId(), chatId, turnId: turn.id, number: instead?.number ?? this.store.nextItemNumber(chatId), createdAt: Date.now(), kind: 'step', action: command === null ? 'other' : 'command', title: visible(title), detail: command && visible(command), about: visible(about), note: null, helper: null, output: null, state: 'done' });
  }

  private last(chatId: string): ResultItem | undefined {
    return this.store.lastItems(chatId).findLast((item) => item.kind === 'result');
  }

  private open(chatId: string): ResultItem | undefined {
    const last = this.last(chatId);
    return last?.state === 'open' ? last : undefined;
  }

  private find({ chatId, turnId, itemId }: ResultId): ResultItem {
    const item = this.store.item(itemId);
    if (item?.kind !== 'result' || item.chatId !== chatId || item.turnId !== turnId) throw new ProblemError('not-found', 'This result does not exist any more.');
    return item;
  }

  private findOpen(id: ResultId): ResultItem {
    const result = this.find(id);
    if (this.open(id.chatId)?.id !== result.id) throw new ProblemError('already-answered', 'This result is not open any more.');
    return result;
  }
}

/** Of a chat, until the user gives it another. */
export function titleFrom(text: string): string {
  const line = text.trim().split('\n')[0]!.trim();
  return line.length > 60 ? `${line.slice(0, 59).trimEnd()}…` : line;
}

/** The first line of what the user asked, cut off between two words when it is long. */
export function subjectFrom(text: string): string {
  const line = text.trim().split('\n')[0]!.replace(/\s+/g, ' ').trim();
  if (line.length <= SUBJECT) return line;
  const cut = line.slice(0, SUBJECT + 1);
  return (cut.includes(' ') ? cut.slice(0, cut.lastIndexOf(' ')) : cut.slice(0, SUBJECT)).replace(/[\s,;:–-]+$/, '');
}

/** An engine that died right after it said so finds the same again. */
const withNew = (saved: Saved[], found: Saved[]) => [...saved, ...found.filter(({ place }) => !saved.some((one) => one.place === place))];
