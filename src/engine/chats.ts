import { isDeepStrictEqual } from 'node:util';
import {
  ProblemError,
  toProblem,
  waitsForUser,
  type Agent,
  type AskItem,
  type Chat,
  type Item,
  type Params,
  type Project,
  type Turn,
  type WaitingMessage,
} from '../protocol/index.ts';
import type { AgentAdapter, Answer, TurnEvents } from './agents/agent.ts';
import { changedFiles, deleteCheckpoint, saveCheckpoint, treeOf } from './git.ts';
import { endLeftover, identify } from './leftovers.ts';
import { findRepository, noteCheckpoints } from './projects.ts';
import { newId, type Store } from './store.ts';

/** Streamed text is stored and sent this often, not for every word. */
const TEXT_INTERVAL = 40;
/** How long a removed chat can be brought back, at least. */
const KEEP_REMOVED = 24 * 60 * 60 * 1000;

type NewItem = Item extends infer One ? (One extends Item ? Omit<One, 'id' | 'chatId' | 'turnId' | 'number' | 'createdAt'> : never) : never;

/** An answer has to name all three, so that it cannot land in another place. */
type AskId = Pick<Params<'answerApproval'>, 'chatId' | 'turnId' | 'itemId'>;

interface RunningTurn {
  stop: AbortController;
  /** Hands the user's answer to the agent, per open item. */
  waiting: Map<string, (answer: boolean | Answer) => void>;
  /** The agent's process, when it told. */
  pid: number | null;
}

/** Chats and their turns: starting, stopping, answering, and storing what agents do. */
export class Chats {
  private adapters: AgentAdapter[] = [];
  private readonly agents = new Map<string, { adapter: AgentAdapter; agent: Agent }>();
  private isFinding = false;
  /** By chat: an agent does one turn at a time. */
  private readonly running = new Map<string, RunningTurn>();

  constructor(private readonly store: Store) {}

  /** Brings the records in order after a crash, and looks up the agents. */
  async start(adapters: AgentAdapter[]) {
    for (const leftover of this.store.processes()) {
      await endLeftover(leftover);
      this.store.removeProcess(leftover.pid);
    }
    for (const { id, repository } of this.store.purgeRemoved(Date.now() - KEEP_REMOVED)) {
      await deleteCheckpoint(repository, id).catch(() => {}); // The repository may be gone.
    }
    for (const turn of this.store.workingTurns()) this.endTurn(turn, { state: 'stopped', stoppedBy: 'engine' });
    this.adapters = adapters;
    // Looking a real agent up takes a second or two, and the window need not wait for it.
    void this.findAgents();
  }

  /** Looks the agents up again. The user may have installed one, signed in, or updated it. */
  async findAgents(only: (agent: Agent) => boolean = () => true) {
    if (this.isFinding) return;
    this.isFinding = true;
    try {
      await Promise.all(this.adapters.map(async (adapter) => {
        const before = [...this.agents.values()].find((one) => one.adapter === adapter);
        if (before && !only(before.agent)) return;
        const agent = await adapter.describe();
        if (isDeepStrictEqual(before?.agent, agent)) return;
        this.agents.set(agent.id, { adapter, agent });
        this.store.announce({ type: 'agent', agent });
      }));
    } finally {
      this.isFinding = false;
    }
  }

  agentList(): Agent[] {
    return [...this.agents.values()].map(({ agent }) => agent);
  }

  /** True when no turn is going on, also not one that waits for the user. */
  isIdle(): boolean {
    return this.running.size === 0;
  }

  /** True when an agent is working and does not wait for the user. */
  isWorking(): boolean {
    return [...this.running.values()].some((turn) => turn.waiting.size === 0);
  }

  startChat({ projectId, agentId, modelId, effortId, text }: Params<'startChat'>): string {
    if (!this.store.project(projectId)) throw new ProblemError('not-found', 'This project does not exist any more.');
    const now = Date.now();
    const chat: Chat = {
      id: newId(),
      projectId,
      title: titleFrom(text),
      agentId,
      ...this.choice(agentId, modelId, effortId),
      createdAt: now,
      updatedAt: now,
      waiting: [],
      removedAt: null,
    };
    this.startTurn(chat, [newMessage(text)]);
    return chat.id;
  }

  updateChat({ chatId, title, modelId, effortId }: Params<'updateChat'>) {
    const chat = this.chat(chatId);
    const choice =
      modelId === undefined && effortId === undefined
        ? {}
        : this.choice(chat.agentId, modelId ?? chat.modelId, effortId === undefined ? chat.effortId : effortId);
    this.store.putChat({ ...chat, ...choice, title: title ?? chat.title });
  }

  sendMessage(chatId: string, text: string) {
    const chat = { ...this.chat(chatId), updatedAt: Date.now() };
    const waiting = [...chat.waiting, newMessage(text)];
    if (this.running.has(chatId)) this.store.putChat({ ...chat, waiting });
    else this.startTurn(chat, waiting);
  }

  takeBackMessage(chatId: string, messageId: string): string {
    const chat = this.chat(chatId);
    const message = chat.waiting.find((one) => one.id === messageId);
    if (!message) throw new ProblemError('already-delivered', 'The agent already has this message.');
    this.store.putChat({ ...chat, waiting: chat.waiting.filter((one) => one !== message) });
    return message.text;
  }

  sendWaiting(chatId: string) {
    const chat = this.chat(chatId);
    if (!chat.waiting.length) throw new ProblemError('already-delivered', 'No message is waiting.');
    this.startTurn(chat, chat.waiting);
  }

  removeChat(chatId: string) {
    const chat = this.chat(chatId);
    this.stopTurn(chatId);
    this.store.removeChat({ ...chat, removedAt: Date.now() });
  }

  restoreChat(chatId: string) {
    const chat = this.store.chat(chatId);
    if (!chat) throw new ProblemError('not-found', 'This chat was removed too long ago to bring it back.');
    if (chat.removedAt !== null) this.store.restoreChat({ ...chat, removedAt: null });
  }

  continueChat(chatId: string) {
    const chat = this.chat(chatId);
    const last = this.store.lastTurn(chatId)?.state;
    if (last === 'done') throw new ProblemError('nothing-to-continue', 'The agent already finished.', 'Send a message instead.');
    this.startTurn(chat, null);
  }

  stopTurn(chatId: string) {
    this.running.get(chatId)?.stop.abort();
  }

  answerApproval(ask: AskId, allowed: boolean) {
    const { item, resolve } = this.openItem(ask, 'approval');
    this.store.putItem({ ...item, state: 'answered', allowed });
    resolve(allowed);
  }

  answerQuestion(ask: AskId, answer: Answer) {
    const { item, resolve } = this.openItem(ask, 'question');
    const unknown = answer.choices.find((choice) => !item.options.some((option) => option.label === choice));
    if (unknown !== undefined) throw new ProblemError('invalid', `“${unknown}” is not one of the options.`);
    if (answer.choices.length > 1 && !item.multiple) throw new ProblemError('invalid', 'Choose one option.');
    if (!answer.choices.length && !answer.text) throw new ProblemError('invalid', 'Choose an option or write an answer.');
    this.store.putItem({ ...item, state: 'answered', answer });
    resolve(answer);
  }

  /** Stores the chat with its new turn, and lets the agent begin. Null goes on with the last turn. */
  private startTurn(chat: Chat, messages: WaitingMessage[] | null) {
    if (this.running.has(chat.id)) {
      throw new ProblemError('busy', 'The agent is still working.', 'Wait until it is done, or stop it first.');
    }
    const { adapter, agent } = this.agent(chat.agentId);
    // Someone who just signed in need not wait until we notice; if not, the turn itself says so.
    if (agent.problem && agent.problem.code !== 'agent-not-signed-in') throw new ProblemError(agent.problem.code, agent.problem.message, agent.problem.fix);
    const project = this.store.project(chat.projectId);
    if (!project) throw new ProblemError('not-found', 'The project of this chat does not exist any more.');
    if (project.trustedAt === null) {
      throw new ProblemError('not-trusted', `You have not said yet whether you trust ${project.name}.`, 'Look at what the folder brings, and trust it first.');
    }

    const turn: Turn = {
      id: newId(),
      chatId: chat.id,
      number: (this.store.lastTurn(chat.id)?.number ?? 0) + 1,
      state: 'working',
      stoppedBy: null,
      problem: null,
      startedAt: Date.now(),
      endedAt: null,
      checkpointId: null,
      checkpointGaps: [],
      usage: null,
    };
    this.store.write(() => {
      this.store.putChat(chat);
      this.store.putTurn(turn);
      if (messages) this.deliver(turn, messages);
    });

    const running: RunningTurn = { stop: new AbortController(), waiting: new Map(), pid: null };
    this.running.set(chat.id, running);
    const { signal } = running.stop;
    const prompt = messages && messages.map((message) => message.text).join('\n\n');
    const events = this.eventsFor(turn, running);
    const { modelId, effortId } = chat;
    void this.withCheckpoint(turn, project, signal, events, () =>
      adapter.run({ prompt, folder: project.folder, modelId, effortId, session: this.store.session(chat.id), signal }, events),
    )
      .then(
        () => ({ state: 'done' as const }),
        (error: unknown) => {
          const problem = toProblem(error);
          if (problem.code === 'internal' && !signal.aborted) console.error(error);
          return { state: 'failed' as const, problem };
        },
      )
      .then((end) => {
        events.flush();
        if (running.pid !== null) this.store.removeProcess(running.pid);
        this.running.delete(chat.id);
        this.endTurn(turn, signal.aborted ? { state: 'stopped', stoppedBy: 'user' } : end);
        if (!signal.aborted && end.state === 'done') this.sendHeld(chat.id);
      });
  }

  /** Keeps the code as it was before the work, and shows what the work changed, however it ended. */
  private async withCheckpoint(turn: Turn, project: Project, signal: AbortSignal, events: TurnEvents, work: () => Promise<void>) {
    const before = await this.checkpoint(turn, project);
    try {
      signal.throwIfAborted();
      await work();
    } finally {
      if (before) {
        const files = await treeOf(before.repository)
          .then((after) => changedFiles(before.repository, project.folder, before.tree, after))
          .catch((error: unknown) => {
            console.error('Could not see what the turn changed.', error);
            return [];
          });
        if (files.length) events.result(files);
      }
    }
  }

  /** Null when there is no git, or git cannot do it. The work goes on, and the window can say so. */
  private async checkpoint(turn: Turn, project: Project) {
    const repository = await findRepository(this.store, project);
    if (!repository) return null;
    try {
      const tree = await treeOf(repository);
      const id = newId();
      const commit = await saveCheckpoint(repository, id, tree);
      this.store.write(() => {
        this.store.addCheckpoint({ id, chatId: turn.chatId, commit, createdAt: Date.now() }, repository);
        this.store.putTurn({ ...this.store.lastTurn(turn.chatId)!, checkpointId: id });
      });
      return { repository, tree };
    } catch (error) {
      console.error(error);
      noteCheckpoints(this.store, project.id, {
        code: 'no-git',
        message: 'Git could not save a checkpoint of this project.',
        fix: 'The reason is in engine.log in the data folder.',
      });
      return null;
    }
  }

  /** After a finished turn, what the agent could not take during it becomes the next one. */
  private sendHeld(chatId: string) {
    const chat = this.store.chat(chatId);
    if (!chat?.waiting.length) return;
    try {
      this.startTurn(chat, chat.waiting);
    } catch (error) {
      // The messages keep waiting, and the user can send them later.
      if (!(error instanceof ProblemError)) throw error;
    }
  }

  /** Turns waiting messages into items of the turn. From here on they cannot be taken back. */
  private deliver(turn: Turn, messages: WaitingMessage[]) {
    this.store.write(() => {
      const chat = this.store.chat(turn.chatId)!;
      this.store.putChat({ ...chat, waiting: chat.waiting.filter((one) => !messages.some(({ id }) => id === one.id)) });
      for (const { text } of messages) this.addItem(turn, { kind: 'text', from: 'user', text });
    });
  }

  private eventsFor(turn: Turn, running: RunningTurn): TurnEvents & { flush(): void } {
    const { store } = this;
    const { stop: { signal }, waiting } = running;
    const itemIds = new Map<string, string>();
    let buffer = { itemId: '', text: '' };
    let timer: NodeJS.Timeout | undefined;

    const flush = () => {
      clearTimeout(timer);
      timer = undefined;
      if (buffer.text) store.appendText(turn.chatId, buffer.itemId, buffer.text);
      buffer = { itemId: '', text: '' };
    };

    const waitForUser = <T extends boolean | Answer>(item: NewItem) => {
      signal.throwIfAborted();
      flush();
      return new Promise<T>((resolve, reject) => {
        const { id } = this.addItem(turn, item);
        const abort = () => reject(new Error('The turn was stopped.'));
        signal.addEventListener('abort', abort, { once: true });
        waiting.set(id, (answer) => {
          signal.removeEventListener('abort', abort);
          waiting.delete(id);
          resolve(answer as T);
        });
      });
    };

    return {
      flush,
      text: (key, piece) => {
        const itemId = itemIds.get(key);
        if (!itemId) {
          flush();
          itemIds.set(key, this.addItem(turn, { kind: 'text', from: 'agent', text: piece }).id);
          return;
        }
        if (buffer.itemId !== itemId) flush();
        buffer = { itemId, text: buffer.text + piece };
        timer ??= setTimeout(flush, TEXT_INTERVAL);
      },
      step: (key, step) => {
        flush();
        const before = store.item(itemIds.get(key) ?? '');
        if (before?.kind === 'step') store.putItem({ ...before, ...step });
        else itemIds.set(key, this.addItem(turn, { kind: 'step', note: null, ...step }).id);
      },
      approve: (ask) => waitForUser<boolean>({ kind: 'approval', note: null, ...ask, state: 'open', allowed: null }),
      ask: (question) => waitForUser<Answer>({ kind: 'question', ...question, state: 'open', answer: null }),
      session: (id) => store.setSession(turn.chatId, id),
      process: (pid) => {
        const started = identify(pid);
        if (!started) return;
        running.pid = pid;
        store.addProcess(started);
      },
      result: (files) => {
        flush();
        this.addItem(turn, { kind: 'result', files });
      },
      usage: (usage) => {
        const now = store.lastTurn(turn.chatId);
        if (now?.id === turn.id) store.putTurn({ ...now, usage });
      },
      takeMessages: () => {
        const messages = signal.aborted ? [] : (store.chat(turn.chatId)?.waiting ?? []);
        if (!messages.length) return [];
        flush();
        this.deliver(turn, messages);
        return messages.map((message) => message.text);
      },
    };
  }

  /** Closes a turn with everything in it that was still open. */
  private endTurn(turn: Turn, end: Partial<Turn> & Pick<Turn, 'state'>) {
    this.store.write(() => {
      for (const item of this.store.itemsOfTurn(turn.id)) {
        if (waitsForUser(item)) this.store.putItem({ ...item, state: 'expired' });
        if (item.kind === 'step' && item.state === 'working') this.store.putItem({ ...item, state: 'stopped' });
      }
      const now = this.store.lastTurn(turn.chatId)!;
      this.store.putTurn({ ...now, endedAt: Date.now(), ...end });
    });
  }

  private addItem(turn: Turn, item: NewItem): Item {
    const { chatId } = turn;
    const number = this.store.nextItemNumber(chatId);
    const added: Item = { id: newId(), chatId, turnId: turn.id, number, createdAt: Date.now(), ...item };
    this.store.putItem(added);
    return added;
  }

  private chat(id: string): Chat {
    const chat = this.store.chat(id);
    if (!chat || chat.removedAt !== null) throw new ProblemError('not-found', 'This chat does not exist any more.');
    return chat;
  }

  private agent(id: string) {
    const found = this.agents.get(id);
    if (!found) throw new ProblemError('agent-unavailable', 'This agent is not available.', 'If Puffin just started, try again in a moment.');
    return found;
  }

  private openItem<K extends AskItem['kind']>({ chatId, turnId, itemId }: AskId, kind: K) {
    const item = this.store.item(itemId);
    if (item?.kind !== kind || item.chatId !== chatId || item.turnId !== turnId) throw new ProblemError('not-found', 'This question does not exist any more.');
    const resolve = this.running.get(item.chatId)?.waiting.get(itemId);
    if (!waitsForUser(item) || !resolve) {
      throw new ProblemError('already-answered', 'This was already answered, or the agent stopped.');
    }
    return { item: item as Extract<AskItem, { kind: K }>, resolve };
  }

  /** Checks a choice of model and effort. A model that does not know the effort gets its own default. */
  private choice(agentId: string, modelId: string, effortId: string | null) {
    const { agent } = this.agent(agentId);
    const model = agent.models.find((one) => one.id === modelId);
    if (!model) throw new ProblemError('invalid', `${agent.name} does not have this model.`, 'Choose another model.');
    const known = model.efforts.some((effort) => effort.id === effortId);
    return { modelId, effortId: known ? effortId : model.defaultEffortId };
  }
}

const newMessage = (text: string): WaitingMessage => ({ id: newId(), text, createdAt: Date.now() });

function titleFrom(text: string): string {
  const line = text.trim().split('\n')[0]!.trim();
  return line.length > 60 ? `${line.slice(0, 59).trimEnd()}…` : line;
}
