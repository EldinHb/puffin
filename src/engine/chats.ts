import {
  ProblemError,
  toProblem,
  waitsForUser,
  type Agent,
  type AskItem,
  type Chat,
  type Item,
  type Params,
  type Turn,
} from '../protocol/index.ts';
import type { AgentAdapter, Answer, TurnEvents } from './agents/agent.ts';
import { newId, type Store } from './store.ts';

/** Streamed text is stored and sent this often, not for every word. */
const TEXT_INTERVAL = 40;

type NewItem = Item extends infer One ? (One extends Item ? Omit<One, 'id' | 'chatId' | 'turnId' | 'number' | 'createdAt'> : never) : never;

interface RunningTurn {
  stop: AbortController;
  /** Hands the user's answer to the agent, per open item. */
  waiting: Map<string, (answer: boolean | Answer) => void>;
}

/** Chats and their turns: starting, stopping, answering, and storing what agents do. */
export class Chats {
  private readonly adapters = new Map<string, AgentAdapter>();
  private readonly agents = new Map<string, Agent>();
  /** By chat: an agent does one turn at a time. */
  private readonly running = new Map<string, RunningTurn>();

  constructor(private readonly store: Store) {}

  /** Brings the records in order after a crash, and looks up the agents. */
  async start(adapters: AgentAdapter[]) {
    for (const turn of this.store.workingTurns()) this.endTurn(turn, { state: 'stopped', stoppedBy: 'engine' });
    for (const adapter of adapters) {
      const agent = await adapter.describe();
      this.adapters.set(agent.id, adapter);
      this.agents.set(agent.id, agent);
      this.store.announce({ type: 'agent', agent });
    }
  }

  agentList(): Agent[] {
    return [...this.agents.values()];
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
    };
    this.startTurn(chat, text);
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
    this.startTurn({ ...this.chat(chatId), updatedAt: Date.now() }, text);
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

  answerApproval(itemId: string, allowed: boolean) {
    const { item, resolve } = this.openItem(itemId, 'approval');
    this.store.putItem({ ...item, state: 'answered', allowed });
    resolve(allowed);
  }

  answerQuestion(itemId: string, answer: Answer) {
    const { item, resolve } = this.openItem(itemId, 'question');
    const unknown = answer.choices.find((choice) => !item.options.some((option) => option.label === choice));
    if (unknown !== undefined) throw new ProblemError('invalid', `“${unknown}” is not one of the options.`);
    if (answer.choices.length > 1 && !item.multiple) throw new ProblemError('invalid', 'Choose one option.');
    if (!answer.choices.length && !answer.text) throw new ProblemError('invalid', 'Choose an option or write an answer.');
    this.store.putItem({ ...item, state: 'answered', answer });
    resolve(answer);
  }

  /** Stores the chat with its new turn, and lets the agent begin. */
  private startTurn(chat: Chat, prompt: string | null) {
    if (this.running.has(chat.id)) {
      throw new ProblemError('busy', 'The agent is still working.', 'Wait until it is done, or stop it first.');
    }
    const adapter = this.adapters.get(chat.agentId);
    const agent = this.agents.get(chat.agentId);
    if (!adapter || !agent) throw new ProblemError('agent-unavailable', 'The agent of this chat is not available.');
    if (agent.problem) throw new ProblemError(agent.problem.code, agent.problem.message, agent.problem.fix);
    const project = this.store.project(chat.projectId);
    if (!project) throw new ProblemError('not-found', 'The project of this chat does not exist any more.');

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
    };
    this.store.write(() => {
      this.store.putChat(chat);
      this.store.putTurn(turn);
      if (prompt !== null) this.addItem(turn, { kind: 'text', from: 'user', text: prompt });
    });

    const running: RunningTurn = { stop: new AbortController(), waiting: new Map() };
    this.running.set(chat.id, running);
    const { signal } = running.stop;
    const events = this.eventsFor(turn, running);
    const { modelId, effortId } = chat;
    void adapter
      .run({ prompt, folder: project.folder, modelId, effortId, signal }, events)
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
        this.running.delete(chat.id);
        this.endTurn(turn, signal.aborted ? { state: 'stopped', stoppedBy: 'user' } : end);
      });
  }

  private eventsFor(turn: Turn, { stop: { signal }, waiting }: RunningTurn): TurnEvents & { flush(): void } {
    const { store } = this;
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
        else itemIds.set(key, this.addItem(turn, { kind: 'step', ...step }).id);
      },
      approve: (ask) => waitForUser<boolean>({ kind: 'approval', ...ask, state: 'open', allowed: null }),
      ask: (question) => waitForUser<Answer>({ kind: 'question', ...question, state: 'open', answer: null }),
      result: (files) => {
        flush();
        this.addItem(turn, { kind: 'result', files });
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
      this.store.putTurn({ ...turn, endedAt: Date.now(), ...end });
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
    if (!chat) throw new ProblemError('not-found', 'This chat does not exist any more.');
    return chat;
  }

  private openItem<K extends AskItem['kind']>(itemId: string, kind: K) {
    const item = this.store.item(itemId);
    if (item?.kind !== kind) throw new ProblemError('not-found', 'This question does not exist any more.');
    const resolve = this.running.get(item.chatId)?.waiting.get(itemId);
    if (!waitsForUser(item) || !resolve) {
      throw new ProblemError('already-answered', 'This was already answered, or the agent stopped.');
    }
    return { item: item as Extract<AskItem, { kind: K }>, resolve };
  }

  /** Checks a choice of model and effort. A model that does not know the effort gets its own default. */
  private choice(agentId: string, modelId: string, effortId: string | null) {
    const agent = this.agents.get(agentId);
    if (!agent) throw new ProblemError('agent-unavailable', 'This agent is not available.');
    const model = agent.models.find((one) => one.id === modelId);
    if (!model) throw new ProblemError('invalid', `${agent.name} does not have this model.`, 'Choose another model.');
    const known = model.efforts.some((effort) => effort.id === effortId);
    return { modelId, effortId: known ? effortId : model.defaultEffortId };
  }
}

function titleFrom(text: string): string {
  const line = text.trim().split('\n')[0]!.trim();
  return line.length > 60 ? `${line.slice(0, 59).trimEnd()}…` : line;
}
