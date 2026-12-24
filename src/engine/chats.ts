import { setTimeout as sleep } from 'node:timers/promises';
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
import type { AgentAdapter, Always, Answer, PlanAnswer, TurnEvents } from './agents/agent.ts';
import { checkFolder, type ProjectSettings } from './folder.ts';
import { capture, changedFiles, deleteCheckpoint, GitError, saveCheckpoint } from './git.ts';
import { planGitChange, type GitRequest } from './git-tool.ts';
import { endProcesses, ProcessTree } from './leftovers.ts';
import { logFault } from './log.ts';
import { isInside } from './paths.ts';
import { allowAddress, allowAlways, findRepository, settingsIfTrusted, trustedSettings } from './projects.ts';
import { describePush, planPush, push, type PushRequest } from './push.ts';
import { newId, type Store } from './store.ts';
import { visible } from './visible.ts';
import { explained } from '../system/problems.ts';

/** How soon the end of a turn is stored again when that failed, in milliseconds. */
const END_AGAIN = 1000;
/** Streamed text is stored and sent this often, not for every word. */
const TEXT_INTERVAL = 40;
/** How long a removed chat can be brought back, at least. */
const KEEP_REMOVED = 24 * 60 * 60 * 1000;

type NewItem = Item extends infer One ? (One extends Item ? Omit<One, 'id' | 'chatId' | 'turnId' | 'number' | 'createdAt'> : never) : never;

/** An answer has to name all three, so that it cannot land in another place. */
type AskId = Pick<Params<'answerApproval'>, 'chatId' | 'turnId' | 'itemId'>;

type AnyAnswer = boolean | Answer | PlanAnswer;

interface RunningTurn {
  stop: AbortController;
  /** Hands the user's answer to the agent, per open item. */
  waiting: Map<string, (answer: AnyAnswer) => void>;
  /** Hands the agent another mode, when it can take one during a turn. */
  setMode: ((modeId: string) => Promise<void>) | null;
  /** Network addresses that the user allowed for this turn. */
  addresses: Set<string>;
  /** What the agent offered to allow for good, by open item. */
  always: Map<string, Always>;
  /** The agent's process and what it started, when it told. */
  processes: ProcessTree | null;
  /** What broke off the turn from our side, such as a full disk. */
  fault: unknown;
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
    await endProcesses(this.store, this.store.processes());
    await this.purge();
    for (const turn of this.store.workingTurns()) this.endTurn(turn, { state: 'stopped', stoppedBy: 'engine' });
    this.adapters = adapters;
    // Looking a real agent up takes a second or two, and the window need not wait for it.
    void this.findAgents();
  }

  /** Deletes chats that were removed long ago. A checkpoint that cannot be deleted now is tried again later. */
  async purge() {
    this.store.purgeRemoved(Date.now() - KEEP_REMOVED);
    for (const { id, repository, commit } of this.store.oldCheckpoints()) {
      try {
        await deleteCheckpoint(repository, id, commit);
        if (this.store.isOpen) this.store.removeCheckpoint(id);
      } catch {
        // The repository may be away, or busy.
      }
      if (!this.store.isOpen) return;
    }
  }

  /** Looks the agents up again. The user may have installed one, signed in, or updated it. */
  async findAgents(only: (agent: Agent) => boolean = () => true) {
    if (this.isFinding) return;
    this.isFinding = true;
    try {
      await Promise.all(this.adapters.map(async (adapter) => {
        const before = [...this.agents.values()].find((one) => one.adapter === adapter);
        if (before && !only(before.agent)) return;
        const processes: ProcessTree[] = [];
        const agent = await adapter.describe((pid) => processes.push(new ProcessTree(this.store, pid)));
        await Promise.all(processes.map((one) => one.end()));
        if (!this.store.isOpen) return;
        if (isDeepStrictEqual(before?.agent, agent)) return;
        this.agents.set(agent.id, { adapter, agent });
        this.store.announce({ type: 'agent', agent: this.shown(agent) });
      }));
    } finally {
      this.isFinding = false;
    }
  }

  agentList(): Agent[] {
    return [...this.agents.values()].map(({ agent }) => this.shown(agent));
  }

  /** With the mode for new chats that the user chose. */
  private shown(agent: Agent): Agent {
    const chosen = this.store.setting(defaultModeOf(agent.id));
    return agent.modes.some(({ id }) => id === chosen) ? { ...agent, defaultModeId: chosen } : agent;
  }

  setDefaultMode(agentId: string, modeId: string) {
    const { agent } = this.agent(agentId);
    if (!agent.modes.some(({ id }) => id === modeId)) throw new ProblemError('invalid', `${agent.name} does not have this mode.`, 'Choose another mode.');
    this.store.setSetting(defaultModeOf(agentId), modeId);
    this.store.announce({ type: 'agent', agent: this.shown(agent) });
  }

  /** True when no turn is going on, also not one that waits for the user. */
  isIdle(): boolean {
    return this.running.size === 0;
  }

  /** True when an agent is working and does not wait for the user. */
  isWorking(): boolean {
    return [...this.running.values()].some((turn) => turn.waiting.size === 0);
  }

  startChat({ projectId, agentId, modelId, effortId, modeId, text, messageId }: Params<'startChat'>): string {
    const known = messageId && this.store.received(messageId);
    if (known) return known;
    if (!this.store.project(projectId)) throw new ProblemError('not-found', 'This project does not exist any more.');
    const now = Date.now();
    const chat: Chat = {
      id: newId(),
      projectId,
      title: titleFrom(text),
      agentId,
      ...this.choice(agentId, modelId, effortId),
      modeId: this.mode(agentId, modelId, modeId, this.shown(this.agent(agentId).agent).defaultModeId),
      createdAt: now,
      updatedAt: now,
      waiting: [],
      removedAt: null,
    };
    this.startTurn(chat, [newMessage(text)], messageId);
    return chat.id;
  }

  async updateChat({ chatId, title, modelId, effortId, modeId }: Params<'updateChat'>) {
    const chat = this.chat(chatId);
    const choice: Partial<Chat> =
      modelId === undefined && effortId === undefined
        ? {}
        : this.choice(chat.agentId, modelId ?? chat.modelId, effortId === undefined ? chat.effortId : effortId);
    if (modelId !== undefined || modeId !== undefined) choice.modeId = this.mode(chat.agentId, modelId ?? chat.modelId, modeId, chat.modeId);
    if (title !== undefined) choice.title = title;
    // The agent first: when it refuses the mode, the chat must not say that it has it.
    if (choice.modeId && choice.modeId !== chat.modeId) await this.running.get(chatId)?.setMode?.(choice.modeId);
    this.store.putChat({ ...this.chat(chatId), ...choice });
  }

  sendMessage({ chatId, text, messageId }: Params<'sendMessage'>) {
    if (messageId && this.store.received(messageId)) return;
    const chat = { ...this.chat(chatId), updatedAt: Date.now() };
    const waiting = [...chat.waiting, newMessage(text, messageId)];
    if (!this.running.has(chatId)) {
      this.startTurn(chat, waiting, messageId);
      return;
    }
    this.store.write(() => {
      this.store.putChat({ ...chat, waiting });
      if (messageId) this.store.setReceived(messageId, chatId);
    });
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

  /** From here on nothing can be answered any more, also when the agent takes a moment to stop. */
  stopTurn(chatId: string) {
    const running = this.running.get(chatId);
    if (!running) return;
    running.stop.abort();
    running.waiting.clear();
    this.expireQuestions(this.store.lastTurn(chatId)!);
  }

  answerApproval(ask: AskId, allowed: boolean, forProject: boolean) {
    const { item, resolve } = this.openItem(ask, 'approval');
    const always = this.running.get(item.chatId)?.always.get(item.id);
    if (forProject && (!allowed || (item.address === null && !always))) throw new ProblemError('invalid', 'This answer cannot be kept for the project.');
    this.store.write(() => {
      this.store.putItem({ ...item, state: 'answered', allowed, forProject });
      if (!forProject) return;
      const { projectId, agentId } = this.store.chat(item.chatId)!;
      if (item.address !== null) allowAddress(this.store, projectId, item.address);
      else if (always) allowAlways(this.store, projectId, agentId, { ...always, rule: visible(always.rule) });
    });
    if (forProject) always?.onChosen();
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

  answerPlan(ask: AskId, answer: PlanAnswer) {
    const { item, resolve } = this.openItem(ask, 'plan');
    const chat = this.chat(item.chatId);
    const { modes } = this.agent(chat.agentId).agent;
    if (answer.modeId !== null) {
      this.mode(chat.agentId, chat.modelId, answer.modeId, null);
      if (modes.find(({ id }) => id === answer.modeId)?.kind === 'plan') throw new ProblemError('invalid', 'In this mode the agent only plans.', 'Choose another mode to carry the plan out.');
    }
    this.store.write(() => {
      this.store.putItem({ ...item, state: 'answered', answer });
      if (answer.modeId !== null) this.store.putChat({ ...chat, modeId: answer.modeId });
    });
    resolve(answer);
  }

  /** Stores the chat with its new turn, and lets the agent begin. Null goes on with the last turn. */
  private startTurn(chat: Chat, messages: WaitingMessage[] | null, messageId?: string) {
    if (this.running.has(chat.id)) {
      throw new ProblemError('busy', 'The agent is still working.', 'Wait until it is done, or stop it first.');
    }
    const { adapter, agent } = this.agent(chat.agentId);
    // Someone who just signed in need not wait until we notice; if not, the turn itself says so.
    if (agent.problem && agent.problem.code !== 'agent-not-signed-in') throw new ProblemError(agent.problem.code, agent.problem.message, agent.problem.fix);
    const project = this.store.project(chat.projectId);
    if (!project) throw new ProblemError('not-found', 'The project of this chat does not exist any more.');
    // When its folder cannot be read, the turn starts and fails, so that the chat shows why and offers Continue.
    const settings = canRead(project.folder) ? trustedSettings(this.store, project) : { texts: [], servers: [], digest: '' };
    // What the agent never got, because the last turn broke off before it began, goes along.
    const prompt = [this.store.prompt(chat.id), ...(messages ?? []).map((message) => message.text)].filter((text) => text !== null).join('\n\n') || null;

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
      models: [],
      chosenModel: null,
    };
    this.store.write(() => {
      this.store.putChat(chat);
      this.store.putTurn(turn);
      this.store.setPrompt(chat.id, prompt);
      if (messages) this.deliver(turn, messages);
      if (messageId) this.store.setReceived(messageId, chat.id);
    });

    const running: RunningTurn = { stop: new AbortController(), waiting: new Map(), setMode: null, addresses: new Set(), always: new Map(), processes: null, fault: null };
    this.running.set(chat.id, running);
    const { signal } = running.stop;
    const events = this.eventsFor(turn, project, running);
    void this.work(turn, project, settings, prompt, adapter, running, events)
      .then(
        () => ({ state: 'done' as const }),
        (error: unknown) => {
          if (!(error instanceof ProblemError) && !signal.aborted) logFault('a turn', error);
          return failed(error);
        },
      )
      .then(async (end) => {
        // When it cannot be stored now, because the disk is full, it is tried until it can.
        for (;;) {
          if (!this.store.isOpen) return; // The next engine marks this turn as stopped.
          try {
            events.flush();
            this.endTurn(turn, running.fault ? failed(running.fault) : signal.aborted ? { state: 'stopped', stoppedBy: 'user' } : end);
            break;
          } catch (error) {
            running.fault ??= error;
            await sleep(END_AGAIN);
          }
        }
        this.running.delete(chat.id);
        if (!signal.aborted && end.state === 'done') this.sendHeld(chat.id);
      })
      .catch((error: unknown) => logFault('the end of a turn', error));
  }

  /** Keeps the code as it was, lets the agent work, and shows what the work changed, however it ended. */
  private async work(
    turn: Turn,
    project: Project,
    settings: ProjectSettings,
    prompt: string | null,
    adapter: AgentAdapter,
    running: RunningTurn,
    events: TurnEvents,
  ) {
    const { signal } = running.stop;
    checkFolder(project.folder, 'choose Continue');
    const before = await this.checkpoint(turn, project, running);
    signal.throwIfAborted();
    const repository = before?.repository ?? (await findRepository(this.store, project).catch(() => null));
    const { agentId, modelId, effortId, modeId } = this.store.chat(turn.chatId)!;
    const allowRules = this.store.project(project.id)!.allowed.filter((one) => one.agentId === agentId).flatMap((one) => one.rules);
    const session = this.store.session(turn.chatId);
    const innerProjects = this.store
      .projects()
      .filter(({ folder }) => folder !== project.folder && isInside(project.folder, folder))
      .map((one) => ({ folder: one.folder, settings: settingsIfTrusted(this.store, one) }));
    try {
      await adapter.run({ prompt, folder: project.folder, repository, hasCheckpoint: before !== null, innerProjects, modelId, effortId, modeId, sandbox: project.sandbox, session, projectSettings: settings.texts, projectServers: settings.servers, allowRules, signal }, events);
    } finally {
      // A program that the agent left behind could still change files.
      await running.processes?.end();
      if (before) {
        const files = await capture(before.repository)
          .then((after) => changedFiles(before.repository, project.folder, before.tree, after.tree))
          .catch((error: unknown) => {
            logFault('looking what a turn changed', error);
            return [];
          });
        if (files.length && this.store.isOpen) events.result(files);
      }
    }
  }

  /** Null when there is no git, or when the user wants to go on without one. */
  private async checkpoint(turn: Turn, project: Project, running: RunningTurn) {
    try {
      const repository = await findRepository(this.store, project);
      if (!repository) return null;
      const captured = await capture(repository);
      const id = newId();
      const commit = await saveCheckpoint(repository, id, captured);
      this.store.write(() => {
        this.store.addCheckpoint({ id, chatId: turn.chatId, commit, createdAt: Date.now() }, project.id, repository);
        this.store.putTurn({ ...this.store.lastTurn(turn.chatId)!, checkpointId: id, checkpointGaps: captured.gaps });
      });
      return { repository, tree: captured.tree };
    } catch (error) {
      if (!(error instanceof GitError)) logFault('saving a checkpoint', error);
      const allowed = await this.waitForUser<boolean>(turn, running, {
        kind: 'approval',
        title: 'Go on without a checkpoint',
        detail: `Puffin could not save the project as it is now. ${error instanceof GitError ? error.reason : 'The place of the fault is in engine.log.'}`,
        note: null,
        reason: 'Without a checkpoint you cannot get back what the agent changes in this turn.',
        ...OPEN,
      });
      if (!allowed) throw new ProblemError('invalid', 'The agent did not start, because there is no checkpoint.', 'Solve what is wrong with git, then choose Continue.');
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

  /** Adds something the user has to answer. Rejects when the turn is stopped. */
  private waitForUser<T extends AnyAnswer>(turn: Turn, { stop: { signal }, waiting, always: offers }: RunningTurn, item: NewItem, always?: Always) {
    signal.throwIfAborted();
    return new Promise<T>((resolve, reject) => {
      const { id } = this.addItem(turn, item);
      if (always) offers.set(id, always);
      const abort = () => reject(new Error('The turn was stopped.'));
      signal.addEventListener('abort', abort, { once: true });
      waiting.set(id, (answer) => {
        signal.removeEventListener('abort', abort);
        waiting.delete(id);
        resolve(answer as T);
      });
    });
  }

  /** The user gave the agent full access in this chat. */
  private asksNothing({ chatId }: Turn): boolean {
    const chat = this.store.chat(chatId);
    return this.agents.get(chat?.agentId ?? '')?.agent.modes.find(({ id }) => id === chat?.modeId)?.kind === 'full';
  }

  private async askToPush(turn: Turn, project: Project, running: RunningTurn, request: PushRequest): Promise<string> {
    const { signal } = running.stop;
    const repository = await findRepository(this.store, project);
    if (!repository) throw new ProblemError('no-git', 'This project is not in a git repository.');
    const plan = await planPush(repository, request);
    if (!plan) return 'The remote already has this branch as it is. There is nothing to push.';
    const { title, detail, reason } = describePush(plan);
    const allowed =
      this.asksNothing(turn) || (await this.waitForUser<boolean>(turn, running, { kind: 'approval', title, detail: visible(detail), note: null, reason, ...OPEN }));
    if (!allowed) return 'The user did not allow this push. Do not try it another way.';
    await push(plan, request, signal);
    return `Pushed ${plan.branch} (${plan.commit.slice(0, 10)}) to ${plan.remote}.`;
  }

  private async changeGit(turn: Turn, project: Project, running: RunningTurn, request: GitRequest) {
    const repository = await findRepository(this.store, project);
    if (!repository) throw new ProblemError('no-git', 'This project is not in a git repository.');
    const { question, run } = await planGitChange(repository, project.folder, request);
    if (question && !this.asksNothing(turn)) {
      const { title, detail, reason } = question;
      const allowed = await this.waitForUser<boolean>(turn, running, { kind: 'approval', title, detail: visible(detail), note: null, reason, ...OPEN });
      if (!allowed) return { text: 'The user did not allow this. Do not try it another way.', worktree: null };
    }
    return run();
  }

  private eventsFor(turn: Turn, project: Project, running: RunningTurn): TurnEvents & { flush(): void } {
    const { store } = this;
    const { signal } = running.stop;
    const itemIds = new Map<string, string>();
    let buffer = { itemId: '', text: '' };
    let timer: NodeJS.Timeout | undefined;

    const flush = () => {
      clearTimeout(timer);
      timer = undefined;
      if (buffer.text) store.appendText(turn.chatId, buffer.itemId, buffer.text); // When this fails, the text stays here.
      buffer = { itemId: '', text: '' };
    };

    /** Nobody waits for this one, so a full disk ends the turn here. The end of the turn says why. */
    const flushLater = () => {
      if (!store.isOpen) return; // The engine is stopping.
      try {
        flush();
      } catch (error) {
        logFault('storing text', error);
        running.fault = error;
        running.stop.abort();
      }
    };

    /** Now that the agent does something, it has the prompt. */
    let hasBegun = false;
    const begun = () => {
      if (!hasBegun) store.setPrompt(turn.chatId, null);
      hasBegun = true;
    };
    const wait = <T extends AnyAnswer>(item: NewItem, always?: Always) => {
      begun();
      flush();
      return this.waitForUser<T>(turn, running, item, always);
    };

    return {
      flush,
      text: (key, piece) => {
        begun();
        const itemId = itemIds.get(key);
        if (!itemId) {
          flush();
          itemIds.set(key, this.addItem(turn, { kind: 'text', from: 'agent', text: piece }).id);
          return;
        }
        if (buffer.itemId !== itemId) flush();
        buffer = { itemId, text: buffer.text + piece };
        timer ??= setTimeout(flushLater, TEXT_INTERVAL);
      },
      step: (key, given) => {
        begun();
        flush();
        const step = { ...given, title: visible(given.title), detail: given.detail && visible(given.detail), note: given.note ? visible(given.note) : null, helper: given.helper ? visible(given.helper) : null };
        const before = store.item(itemIds.get(key) ?? '');
        if (before?.kind === 'step') store.putItem({ ...before, ...step });
        else itemIds.set(key, this.addItem(turn, { kind: 'step', ...step }).id);
      },
      approve: async ({ title, detail, reason, note, helper, address, always }) => {
        const isAllowed = () => running.addresses.has(address!) || store.project(project.id)?.addresses.some((one) => one.address === address);
        if (address !== undefined && isAllowed()) return true;
        const allowed = await wait<boolean>({
          kind: 'approval',
          title: visible(title),
          detail: visible(detail),
          note: note ? visible(note) : null,
          reason: reason && visible(reason),
          ...OPEN,
          helper: helper ? visible(helper) : null,
          address: address ?? null,
          always: always ? visible(always.rule) : null,
        }, always);
        if (allowed && address !== undefined) running.addresses.add(address);
        return allowed;
      },
      ask: (question) => wait<Answer>({ kind: 'question', ...question, state: 'open', answer: null }),
      plan: ({ text, helper }) => wait<PlanAnswer>({ kind: 'plan', text, helper: helper ? visible(helper) : null, state: 'open', answer: null }),
      mode: (modeId) => {
        const chat = store.chat(turn.chatId)!;
        if (chat.modeId !== modeId) store.putChat({ ...chat, modeId });
      },
      onMode: (change) => {
        running.setMode = change;
      },
      push: (request) => {
        flush();
        return this.askToPush(turn, project, running, request);
      },
      git: (request) => {
        flush();
        return this.changeGit(turn, project, running, request);
      },
      session: (id) => {
        if (id !== null) begun(); // Without a session it could not begin.
        store.setSession(turn.chatId, id);
      },
      process: (pid) => {
        running.processes = new ProcessTree(store, pid);
      },
      result: (files) => {
        flush();
        this.addItem(turn, { kind: 'result', files });
      },
      usage: (usage) => {
        const now = store.lastTurn(turn.chatId);
        if (now?.id === turn.id) store.putTurn({ ...now, usage });
      },
      model: (name) => {
        const now = store.lastTurn(turn.chatId);
        if (now?.id === turn.id && !now.models.includes(name)) store.putTurn({ ...now, models: [...now.models, name] });
      },
      chosenModel: (name) => {
        const now = store.lastTurn(turn.chatId);
        if (now?.id === turn.id) store.putTurn({ ...now, chosenModel: name });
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
      this.expireQuestions(turn);
      for (const item of this.store.itemsOfTurn(turn.id)) {
        if (item.kind === 'step' && item.state === 'working') this.store.putItem({ ...item, state: 'stopped' });
      }
      const now = this.store.lastTurn(turn.chatId)!;
      this.store.putTurn({ ...now, endedAt: Date.now(), ...end });
    });
  }

  private expireQuestions(turn: Turn) {
    this.store.write(() => {
      for (const item of this.store.itemsOfTurn(turn.id)) if (waitsForUser(item)) this.store.putItem({ ...item, state: 'expired' });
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

  /**
   * Checks a mode for a model that is known to exist. Without a choice it stays as it was, unless the
   * model does not have that; then it is the most careful one, because the user did not choose it.
   */
  private mode(agentId: string, modelId: string, chosen: string | undefined, before: string | null): string | null {
    const { agent } = this.agent(agentId);
    const without = agent.models.find((one) => one.id === modelId)?.withoutModes ?? [];
    const missing = (id: string | null) => !agent.modes.some((one) => one.id === id) || without.some(({ modeId }) => modeId === id);
    if (chosen === undefined) return missing(before) ? (agent.modes.find(({ id }) => !missing(id))?.id ?? null) : before;
    if (missing(chosen)) {
      const reason = without.find(({ modeId }) => modeId === chosen)?.reason ?? `${agent.name} does not have this mode.`;
      throw new ProblemError('invalid', reason, 'Choose another mode.');
    }
    return chosen;
  }
}

const failed = (error: unknown) => ({ state: 'failed' as const, problem: toProblem(explained(error)) });

/** The name under which the user's choice is stored. */
const defaultModeOf = (agentId: string) => `default-mode-${agentId}`;

function canRead(folder: string) {
  try {
    checkFolder(folder);
    return true;
  } catch {
    return false;
  }
}

/** A question for the user that has no answer yet. */
const OPEN = { state: 'open' as const, allowed: null, forProject: false, helper: null, address: null, always: null };

const newMessage = (text: string, id: string = newId()): WaitingMessage => ({ id, text, createdAt: Date.now() });

function titleFrom(text: string): string {
  const line = text.trim().split('\n')[0]!.trim();
  return line.length > 60 ? `${line.slice(0, 59).trimEnd()}…` : line;
}
