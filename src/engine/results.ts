import { isDeepStrictEqual } from 'node:util';
import { ProblemError, toProblem, type ChangedRepository, type Chat, type FileDiff, type Item, type Params, type Problem, type ResultItem, type TestRun, type Turn, testsOf, visible } from '../protocol/index.ts';
import { stillClashing } from './clashes.ts';
import { HalfDoneError, type Accepted, type Copies, type Finished, type TellSaved } from './copies.ts';
import { logFault } from './log.ts';
import { repository } from './repositories.ts';
import { newId, type Store } from './store.ts';
import { LATE, type Saved } from './take.ts';

/** Why an Accept was refused, when that is still so until the user does something. */
const LASTING = new Set<Problem['code']>(['conflict', 'outdated', 'cannot-accept', 'folder-missing', 'disk-full']);
/** How much of what the tests print is kept, in characters. */
const KEPT_OUTPUT = 20_000;
const MOST_NAMED = 10;
/** As long as the first line of a commit message should be. */
const SUBJECT = 72;

type Added = { [K in 'result' | 'step']: Omit<Extract<Item, { kind: K }>, 'id' | 'chatId' | 'turnId' | 'number' | 'createdAt'> }['result' | 'step'];

type ResultId = Pick<Params<'acceptResult'>, 'chatId' | 'turnId' | 'itemId'>;

/** On the card it looks like a branch that moved on, with the same button: Puffin looks at the copy again. */
const UNSEEN = new ProblemError('outdated', 'There is newer work in the copy of this chat that this result does not show, because Puffin could not look at it.', 'Bring the result up to date. Then look at it again.');
/** For one that was accepted in part, which only a new result can replace. */
const UNSEEN_IN_PART = new ProblemError('outdated', UNSEEN.message, 'Send a message. The next result has the rest of the work.');
const isAboutUnseen = (problem: Problem | null) => problem?.message === UNSEEN.problem.message;

/** The results of chats that have their own copies: tests, Accept, throwing away, and what a rewind does to them. */
export class Results {
  /** By chat. */
  private readonly testing = new Map<string, AbortController>();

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
    for (const { itemId, ...outcome } of await this.copies.recover()) this.settle(itemId, outcome);
    for (const job of this.store.jobs()) {
      if (job.kind === 'late') await this.saveLate(job.itemId);
      if (job.kind === 'look') await this.showAgain(job.chatId);
    }
  }

  /** Shows what is in the copies after a turn. A turn that changed nothing leaves the result before it open. */
  async show(turn: Turn, proposed: Map<string, string>, add: (item: Added) => void, isInTeam = false) {
    const made = await this.copies.finish(this.store.chat(turn.chatId)!, turn);
    if (!this.store.isOpen) return;
    this.setSeen(turn.chatId);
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
    if (isInTeam) return; // The result comes when the team is done, and has all of it.
    const last = this.last(turn.chatId);
    const before = last?.state === 'open' || last?.state === 'partly-accepted' ? last : undefined;
    const messageOf = ({ repositoryId, message }: Finished['repositories'][number]) =>
      proposed.get(repositoryId) ?? message ?? (before?.repositories.find((one) => one.repositoryId === repositoryId && !one.accepted)?.message || this.subjectFor(turn));
    const repositories = made.repositories.map((one) => ({ ...one, message: messageOf(one), tests: null, accepted: null }));
    if (before?.state === 'open' && repositories.length && !made.isNew) {
      if (proposed.size || isAboutUnseen(before.problem)) this.store.putItem({ ...before, problem: isAboutUnseen(before.problem) ? this.troubleOf(before) : before.problem, repositories: before.repositories.map((one) => ({ ...one, message: proposed.get(one.repositoryId) ?? one.message })) });
      return;
    }
    this.store.write(() => {
      if (before) this.store.putItem({ ...before, state: 'replaced', problem: null });
      if (before?.state === 'partly-accepted') this.store.removeJob(before.id); // The new one has the rest.
      // The user has nothing to decide about work that Puffin sends by itself.
      if (repositories.length) add({ kind: 'result', repositories, state: chat.byItself ? 'shown' : 'open', problem: this.clashIn(repositories), canBringBack: false });
    });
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

  /** For when the agent proposes no commit message: what the user asked. */
  private subjectFor(turn: Turn): string {
    const asked = this.store.itemsOfTurn(turn.id).find((item) => item.kind === 'text' && item.from === 'user');
    return subjectFrom(asked?.kind === 'text' ? asked.text : this.store.chat(turn.chatId)!.title);
  }

  /** Runs the tests of the repositories in the open result, unless they already ran. */
  test(chatId: string) {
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
    this.store.write(() => {
      for (const { repositoryId, command } of runs) this.putTests(result.id, repositoryId, { command, state: 'running', output: '' });
    });
    const each = runs.map(async ({ repositoryId, command, copy, inSandbox }) => {
      const { hasWorked, output } = await this.copies.run(copy, command, inSandbox, stop.signal).catch((error: unknown) => {
        if (!stop.signal.aborted) logFault('running the tests', error);
        return { hasWorked: false, output: 'The command could not be run.' };
      });
      if (!stop.signal.aborted && this.store.isOpen) this.putTests(result.id, repositoryId, { command, state: hasWorked ? 'passed' : 'failed', output: output.slice(-KEPT_OUTPUT) });
    });
    void Promise.allSettled(each).then((ends) => {
      if (this.testing.get(chatId) === stop) this.testing.delete(chatId);
      for (const end of ends) if (end.status === 'rejected') logFault('storing the tests', end.reason);
    });
  }

  private putTests(id: string, repositoryId: string, tests: TestRun) {
    const now = this.store.item(id);
    if (now?.kind === 'result') this.store.putItem({ ...now, repositories: now.repositories.map((one) => (one.repositoryId === repositoryId ? { ...one, tests } : one)) });
  }

  /** From here on the copies may change. */
  endTests(chatId: string) {
    this.testing.get(chatId)?.abort();
    this.testing.delete(chatId);
    const result = this.last(chatId);
    if (!result || testsOf(result) !== 'running') return;
    const stopped = (one: ChangedRepository) => (one.tests?.state === 'running' ? { ...one, tests: { ...one.tests, state: 'stopped' as const } } : one);
    this.store.putItem({ ...result, repositories: result.repositories.map(stopped) });
  }

  /** The agent goes on, so what was thrown away stays away. */
  goOn(chatId: string) {
    this.endTests(chatId);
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

  async accept({ messages = [], newBranch: asked, ...id }: Params<'acceptResult'>) {
    const newBranch = asked?.normalize('NFC'); // As git writes it down.
    const before = this.find(id);
    const known = before.state === 'partly-accepted' ? before : this.findOpen(id);
    this.checkWish(known, messages, newBranch);
    const result = { ...known, repositories: known.repositories.map((one) => (one.accepted ? one : { ...one, message: messages.find(({ repositoryId }) => repositoryId === one.repositoryId)?.message ?? one.message })) };
    if (this.isBehind(id.chatId) || isAboutUnseen(known.problem)) throw known.state === 'open' ? UNSEEN : UNSEEN_IN_PART;
    const clash = this.clashIn(known.repositories.filter(({ accepted }) => !accepted));
    if (clash) throw new ProblemError(clash.code, clash.message, clash.fix);
    if (messages.length) this.store.putItem(result); // What the user wrote stays, also when it cannot be accepted now.
    const { accepted, problem } = await this.copies.accept(this.store.chat(id.chatId)!, result, newBranch).catch((error: unknown) => {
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
      if (!done) return one;
      const { commit, branch, newer, isElsewhere, saved, isNewBranch } = done;
      return { ...one, accepted: { commit, branch, newer, isElsewhere, saved, isNewBranch } };
    });
    this.store.write(() => {
      this.store.putItem({ ...now, repositories, problem, state: problem ? 'partly-accepted' : 'accepted' });
      if (!problem) this.store.removeJob(itemId);
    });
  }

  /** Puts the work on the branch as it is now. Returns what the agent has to solve; without that the result itself shows what it became. */
  async update(id: ResultId): Promise<string | null> {
    const open = this.findOpen(id);
    this.endTests(id.chatId);
    // First the user sees what is in it.
    if (this.isBehind(id.chatId) || isAboutUnseen(open.problem)) {
      await this.refresh(id, 'engine');
      this.test(id.chatId);
      return null;
    }
    const clashes = await this.copies.update(this.store.chat(id.chatId)!);
    if (!clashes.length) {
      await this.refresh(id, 'engine');
      return null;
    }
    const named = (hasMarkers: boolean) => clashes.filter((one) => one.hasMarkers === hasMarkers).map(({ path }) => path).join(', ');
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
      if (!(error instanceof ProblemError) && this.store.isOpen) this.store.putItem({ ...this.find(id), problem: UNSEEN.problem });
      throw error;
    });
    this.setSeen(id.chatId);
    const result = this.find(id);
    const messageOf = (repositoryId: string) => result.repositories.find((one) => one.repositoryId === repositoryId)?.message;
    this.putKept(chat, made);
    if (!made.isNew && by === 'engine') {
      this.store.putItem({ ...result, problem: this.clashIn(result.repositories) }); // With its tests, which are still true.
      return;
    }
    const repositories = made.repositories.map((one) => ({ ...one, message: messageOf(one.repositoryId) ?? one.message ?? '', tests: null, accepted: null }));
    // Nothing changed in why an Accept was refused, when the copy only has what the user did.
    const before = by === 'user' && !this.clashIn(result.repositories) && !isAboutUnseen(result.problem) ? result.problem : null;
    // With nothing left, the branch has all of it already.
    this.store.putItem({ ...result, problem: this.clashIn(repositories) ?? before, ...(repositories.length ? { repositories } : { state: 'replaced' }) });
  }

  /** After someone changed the copies by hand. */
  async lookAgain(id: ResultId) {
    this.findOpen(id);
    this.endTests(id.chatId);
    await this.refresh(id, 'user');
    this.test(id.chatId);
  }

  async throwAway(id: ResultId) {
    const result = this.findOpen(id);
    this.endTests(id.chatId);
    const isWhole = await this.copies.throwAway(this.store.chat(id.chatId)!, result);
    this.store.write(() => {
      if (isWhole) this.setSeen(id.chatId); // What nobody could see is not in the copy any more.
      this.store.putItem({ ...this.find(id), state: 'thrown-away', canBringBack: true });
    });
  }

  async bringBack(id: ResultId) {
    const result = this.find(id);
    if (!result.canBringBack) throw new ProblemError('too-late', 'Work went on after this was thrown away, so it cannot be brought back.');
    const saved = await this.copies.bringBack(this.store.chat(id.chatId)!, result);
    this.store.write(() => {
      this.store.putItem({ ...result, state: 'open', problem: this.troubleOf(result), canBringBack: false });
      this.toShow(id.chatId);
    });
    await this.showAgain(id.chatId);
    return { saved };
  }

  async rewind(chatId: string, turn: Turn) {
    this.endTests(chatId);
    await this.copies.rewind(this.store.chat(chatId)!, turn);
    const now = Date.now();
    this.store.write(() => {
      this.store.putChat({ ...this.store.chat(chatId)!, rewoundAt: now });
      this.store.removeTurns(chatId, turn.number, now);
      // The agent forgets what is taken away.
      this.store.keepSession(chatId, chatId);
      const before = this.store.keptSession(turn.id);
      if (before !== undefined) this.store.setSession(chatId, before, true);
      // The result before it holds everything again.
      const last = this.last(chatId);
      if (last?.state === 'replaced' || (last?.state === 'open' && (isAboutUnseen(last.problem) || this.isBehind(chatId)))) this.store.putItem({ ...last, state: 'open', problem: this.troubleOf(last) });
      if (last?.state === 'partly-accepted' && isAboutUnseen(last.problem) && !this.isBehind(chatId)) this.store.putItem({ ...last, problem: null });
      this.toShow(chatId);
    });
    await this.showAgain(chatId);
  }

  async undoRewind(chatId: string) {
    const chat = this.store.chat(chatId)!;
    if (chat.rewoundAt === null) throw new ProblemError('too-late', 'There is nothing to bring back any more.');
    this.endTests(chatId);
    const saved = await this.copies.undoRewind(chat);
    const before = this.open(chatId);
    this.store.write(() => {
      this.store.putChat({ ...chat, rewoundAt: null });
      this.store.restoreTurns(chatId, chat.rewoundAt!);
      this.store.setSession(chatId, this.store.keptSession(chatId) ?? null, true);
      if (before && this.last(chatId)!.id !== before.id) this.store.putItem({ ...before, state: 'replaced', problem: null });
      if (this.isBehind(chatId)) this.tellUnseen(chatId);
      this.toShow(chatId);
    });
    await this.showAgain(chatId);
    return { saved };
  }

  /** Written down together with what changed the copies, so that the next engine looks when this one cannot any more. */
  private toShow(chatId: string) {
    this.store.putJob({ kind: 'look', id: `look-${chatId}`, chatId });
  }

  /**
   * Lets the card show what is in the copies, after Puffin put something else in them: work of a turn that
   * nobody could look at then, or of the user, can be in it. When this look fails, the card says so.
   */
  private async showAgain(chatId: string) {
    const result = this.open(chatId);
    const id = result && { chatId, turnId: result.turnId, itemId: result.id };
    try {
      if (id) await this.refresh(id, 'engine');
      else if (await this.hasHidden(chatId)) this.tellHidden(chatId, 'There is work in the copy of this chat that no result shows.');
    } catch (error) {
      logFault('looking what is in the copies now', error);
      if (!this.store.isOpen) return;
      if (id) this.store.putItem({ ...this.find(id), problem: UNSEEN.problem });
      else this.tellHidden(chatId, 'Puffin could not look at the copy of this chat, so there can be work in it that no result shows.');
    }
    if (!this.store.isOpen) return;
    this.store.removeJob(`look-${chatId}`);
    this.test(chatId);
  }

  /** Whether there is work without a card. */
  private async hasHidden(chatId: string): Promise<boolean> {
    const turn = this.store.lastTurn(chatId);
    if (!turn || this.last(chatId)?.state === 'partly-accepted') return false;
    // Under another name, because the files of the result of this turn stay as they are.
    const { repositories } = await this.copies.finish(this.store.chat(chatId)!, { ...turn, id: `${turn.id}-now` }, 'engine');
    return repositories.length > 0 && this.store.isOpen;
  }

  /** Without an open card nothing can be accepted. */
  private tellHidden(chatId: string, what: string) {
    const turn = this.store.lastTurn(chatId);
    if (!turn) return;
    this.store.putTurn({ ...turn, isUnseen: true });
    if (turn.problem) return; // It says it itself.
    const about = `${what} Send a message. The next result has all of it.`;
    this.store.putItem({ id: newId(), chatId, turnId: turn.id, number: this.store.nextItemNumber(chatId), createdAt: Date.now(), kind: 'step', action: 'other', title: 'Look at what is in the copy', detail: null, about, note: null, helper: null, output: null, state: 'done' });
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

/** The first line of what the user asked, cut off between two words when it is long. */
export function subjectFrom(text: string): string {
  const line = text.trim().split('\n')[0]!.replace(/\s+/g, ' ').trim();
  if (line.length <= SUBJECT) return line;
  const cut = line.slice(0, SUBJECT + 1);
  return (cut.includes(' ') ? cut.slice(0, cut.lastIndexOf(' ')) : cut.slice(0, SUBJECT)).replace(/[\s,;:–-]+$/, '');
}

/** An engine that died right after it said so finds the same again. */
const withNew = (saved: Saved[], found: Saved[]) => [...saved, ...found.filter(({ place }) => !saved.some((one) => one.place === place))];
