import { ProblemError, type ChangedRepository, type FileDiff, type Item, type Params, type Problem, type ResultItem, type TestRun, type Turn, testsOf } from '../protocol/index.ts';
import type { Accepted, Copies } from './copies.ts';
import { logFault } from './log.ts';
import type { Store } from './store.ts';
import { visible } from './visible.ts';

/** How much of what the tests print is kept, in characters. */
const KEPT_OUTPUT = 20_000;
const MOST_NAMED = 10;

type Added = { [K in 'result' | 'step']: Omit<Extract<Item, { kind: K }>, 'id' | 'chatId' | 'turnId' | 'number' | 'createdAt'> }['result' | 'step'];

type ResultId = Pick<Params<'acceptResult'>, 'chatId' | 'turnId' | 'itemId'>;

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
  }

  /** Shows what is in the copies after a turn. A turn that changed nothing leaves the result before it open. */
  async show(turn: Turn, add: (item: Added) => void) {
    const made = await this.copies.finish(this.store.chat(turn.chatId)!, turn);
    if (!this.store.isOpen) return;
    for (const { repositoryId, paths } of made.leftOut) {
      const title = `Leave out what changed in ${this.store.repository(repositoryId)!.name}`;
      const detail = `This chat may only read it, so this is not in the result: ${paths.slice(0, MOST_NAMED).join(', ')}${paths.length > MOST_NAMED ? ` and ${paths.length - MOST_NAMED} more` : ''}`;
      add({ kind: 'step', action: 'other', title, detail: visible(detail), note: null, helper: null, output: null, state: 'done' });
    }
    const last = this.last(turn.chatId);
    const before = last?.state === 'open' || last?.state === 'partly-accepted' ? last : undefined;
    if (before?.state === 'open' && made.repositories.length && !made.isNew) return;
    const repositories = made.repositories.map((one) => ({ ...one, tests: null, accepted: null }));
    this.store.write(() => {
      if (before) this.store.putItem({ ...before, state: 'replaced', problem: null });
      if (before?.state === 'partly-accepted') this.store.removeJob(before.id); // The new one has the rest.
      if (repositories.length) add({ kind: 'result', repositories, state: 'open', problem: null, canBringBack: false });
    });
  }

  /** Runs the tests of the repositories in the open result, unless they already ran. */
  test(chatId: string) {
    const result = this.open(chatId);
    const copies = this.store.chat(chatId)?.repositories;
    if (!result || !copies) return;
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
    if (result.state === 'shown') throw new ProblemError('invalid', 'This chat works in the folder itself, so the lines are not kept.');
    const changed = result.repositories.find((one) => one.repositoryId === repositoryId);
    if (!changed?.files.some((file) => file.path === path)) throw new ProblemError('not-found', `${path} is not in this result.`);
    return this.copies.diff(this.store.chat(id.chatId)!, result, repositoryId, path);
  }

  async accept(id: ResultId, newBranch?: string) {
    const before = this.find(id);
    const result = before.state === 'partly-accepted' ? before : this.findOpen(id);
    const { accepted, problem } = await this.copies.accept(this.store.chat(id.chatId)!, result, newBranch).catch((error: unknown) => {
      const { problem } = error instanceof ProblemError ? error : { problem: null };
      if (result.state === 'open' && (problem?.code === 'conflict' || problem?.code === 'cannot-accept')) this.store.putItem({ ...this.find(id), problem });
      throw error;
    });
    this.endTests(id.chatId);
    this.settle(result.id, { accepted, problem });
  }

  /** Stores how an Accept ended. */
  private settle(itemId: string, { accepted, problem }: { accepted: Accepted[]; problem: Problem | null }) {
    const now = this.store.item(itemId);
    if (now?.kind !== 'result') return;
    const repositories = now.repositories.map((one) => {
      const done = accepted.find(({ repositoryId }) => repositoryId === one.repositoryId);
      return done ? { ...one, accepted: { commit: done.commit, branch: done.branch, newer: done.newer, isNewBranch: done.isNewBranch } } : one;
    });
    this.store.write(() => {
      this.store.putItem({ ...now, repositories, problem, state: problem ? 'partly-accepted' : 'accepted' });
      if (!problem) this.store.removeJob(itemId);
    });
  }

  /** Returns what the agent has to do. */
  async update(id: ResultId): Promise<string> {
    this.findOpen(id);
    this.endTests(id.chatId);
    const files = await this.copies.update(this.store.chat(id.chatId)!);
    if (!files.length) throw new ProblemError('invalid', 'Nothing clashes any more.', 'Accept the result.');
    return `Newer commits change the same lines as your work, in ${files.join(', ')}. They are in your copy now, with conflict markers. Solve the conflicts so that both changes keep working.`;
  }

  async throwAway(id: ResultId) {
    const result = this.findOpen(id);
    this.endTests(id.chatId);
    await this.copies.throwAway(this.store.chat(id.chatId)!, result);
    this.store.putItem({ ...this.find(id), state: 'thrown-away', canBringBack: true });
  }

  async bringBack(id: ResultId) {
    const result = this.find(id);
    if (!result.canBringBack) throw new ProblemError('too-late', 'Work went on after this was thrown away, so it cannot be brought back.');
    await this.copies.bringBack(this.store.chat(id.chatId)!, result);
    this.store.putItem({ ...result, state: 'open', problem: null, canBringBack: false });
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
      if (last?.state === 'replaced') this.store.putItem({ ...last, state: 'open' });
    });
  }

  async undoRewind(chatId: string) {
    const chat = this.store.chat(chatId)!;
    if (chat.rewoundAt === null) throw new ProblemError('too-late', 'There is nothing to bring back any more.');
    this.endTests(chatId);
    await this.copies.undoRewind(chat);
    const before = this.open(chatId);
    this.store.write(() => {
      this.store.putChat({ ...chat, rewoundAt: null });
      this.store.restoreTurns(chatId, chat.rewoundAt!);
      this.store.setSession(chatId, this.store.keptSession(chatId) ?? null, true);
      if (before && this.last(chatId)!.id !== before.id) this.store.putItem({ ...before, state: 'replaced', problem: null });
    });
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
