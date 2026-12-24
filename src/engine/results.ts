import { ProblemError, type FileDiff, type Params, type Project, type ResultItem, type Turn } from '../protocol/index.ts';
import type { Copies } from './copies.ts';
import { logFault } from './log.ts';
import type { Store } from './store.ts';

/** How much of what the tests print is kept, in characters. */
const KEPT_OUTPUT = 20_000;

type ResultId = Pick<Params<'acceptResult'>, 'chatId' | 'turnId' | 'itemId'>;

/** The results of chats that have their own copy: tests, Accept, throwing away, and what a rewind does to them. */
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

  /** After a crash. Nothing goes on by itself. */
  start() {
    for (const item of this.store.snapshot().items) if (item.kind === 'result') this.endTests(item.chatId);
  }

  /** Shows what is in the copy after a turn. A turn that changed nothing leaves the result before it open. */
  async show(turn: Turn, add: (item: Omit<ResultItem, 'id' | 'chatId' | 'turnId' | 'number' | 'createdAt'>) => void) {
    const made = await this.copies.finish(this.store.chat(turn.chatId)!, turn);
    if (!this.store.isOpen) return;
    const before = this.open(turn.chatId);
    if (before && made && !made.isNew) return;
    this.store.write(() => {
      if (before) this.store.putItem({ ...before, state: 'replaced' });
      if (made) add({ kind: 'result', files: made.files, gaps: made.gaps, state: 'open', tests: null, accepted: null, canBringBack: false });
    });
  }

  /** Runs the project's tests for the open result, unless they already ran. */
  test(chatId: string, project: Project) {
    const result = this.open(chatId);
    const copy = this.store.chat(chatId)?.worktree;
    if (!result || !copy || project.test === null || (result.tests && result.tests.state !== 'stopped')) return;
    const command = project.test;
    const stop = new AbortController();
    this.testing.set(chatId, stop);
    this.store.putItem({ ...result, tests: { command, state: 'running', output: '' } });
    this.copies
      .run(copy, command, stop.signal)
      .catch((error: unknown) => {
        if (!stop.signal.aborted) logFault('running the tests', error);
        return { hasWorked: false, output: 'The command could not be run.' };
      })
      .then(({ hasWorked, output }) => {
        if (stop.signal.aborted || !this.store.isOpen) return;
        this.testing.delete(chatId);
        const now = this.store.item(result.id);
        if (now?.kind === 'result') this.store.putItem({ ...now, tests: { command, state: hasWorked ? 'passed' : 'failed', output: output.slice(-KEPT_OUTPUT) } });
      })
      .catch((error: unknown) => logFault('storing the tests', error));
  }

  /** From here on the copy may change. */
  endTests(chatId: string) {
    this.testing.get(chatId)?.abort();
    this.testing.delete(chatId);
    const result = this.last(chatId);
    if (result?.tests?.state === 'running') this.store.putItem({ ...result, tests: { ...result.tests, state: 'stopped' } });
  }

  /** The agent goes on, so what was thrown away stays away. */
  goOn(chatId: string) {
    this.endTests(chatId);
    const result = this.last(chatId);
    if (result?.canBringBack) this.store.putItem({ ...result, canBringBack: false });
  }

  async diff({ path, ...id }: Params<'loadDiff'>): Promise<FileDiff> {
    const result = this.find(id);
    if (result.state === 'shown') throw new ProblemError('invalid', 'This chat works in the project folder itself, so the lines are not kept.');
    if (!result.files.some((file) => file.path === path)) throw new ProblemError('not-found', `${path} is not in this result.`);
    return this.copies.diff(this.store.chat(id.chatId)!, result, path);
  }

  async accept(id: ResultId, project: Project) {
    const result = this.findOpen(id);
    const accepted = await this.copies.accept(project, this.store.chat(id.chatId)!, result);
    this.endTests(id.chatId);
    this.store.putItem({ ...this.find(id), state: 'accepted', accepted });
    return { commit: accepted.commit };
  }

  /** Returns what the agent has to do. */
  async update(id: ResultId, project: Project): Promise<string> {
    this.findOpen(id);
    this.endTests(id.chatId);
    const files = await this.copies.update(project, this.store.chat(id.chatId)!);
    if (!files.length) throw new ProblemError('invalid', 'Nothing clashes any more.', 'Accept the result.');
    return `Newer commits of the project change the same lines as your work, in ${files.join(', ')}. They are in your copy now, with conflict markers. Solve the conflicts so that both changes keep working.`;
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
    this.store.putItem({ ...result, state: 'open', canBringBack: false });
  }

  async rewind(chatId: string, turn: Turn) {
    this.endTests(chatId);
    await this.copies.rewind(this.store.chat(chatId)!, turn);
    const now = Date.now();
    this.store.write(() => {
      this.store.putChat({ ...this.store.chat(chatId)!, rewoundAt: now });
      this.store.removeTurns(chatId, turn.number, now);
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
      if (before && this.last(chatId)!.id !== before.id) this.store.putItem({ ...before, state: 'replaced' });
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
