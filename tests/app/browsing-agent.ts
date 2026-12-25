import type { ApprovalItem, BridgeEvent, Page as Shown, StepItem } from '../../src/protocol/index.ts';
import { emptyState, nextState, type ClientState } from '../../src/protocol/index.ts';
import { expect, type Browsing, type Global } from './browsing.ts';

/** A scripted agent in a chat of its own, that calls the real tools of the browser. */
export class Agent {
  static state: ClientState = emptyState;
  chatId = '';

  constructor(
    private readonly web: Browsing,
    private readonly modeId: string,
  ) {}

  static async follow(web: Browsing) {
    Agent.state = emptyState;
    await web.window.exposeFunction('report', (event: BridgeEvent) => void (Agent.state = nextState(Agent.state, event))).catch(() => {}); // It stays when the window loads again.
    await web.window.evaluate(() => {
      const all = globalThis as Global & { report: (event: BridgeEvent) => void };
      all.puffin.listen((event) => all.report(event));
    });
    await expect.poll(() => Agent.state.agents.length).toBeGreaterThan(0);
    const { id: repositoryId, brings } = Agent.state.repositories.find((one) => one.folder.endsWith('/p'))!;
    await Agent.ask(web, 'trustRepository', { repositoryId, brings });
  }

  static ask = (web: Browsing, method: string, params: unknown) =>
    web.window.evaluate(async ([method, params]) => {
      const reply = await (globalThis as Global).puffin.request(method as 'loadChat', params as never);
      if (!reply.ok) throw new Error(reply.problem.message);
      return reply.value as unknown;
    }, [method, params] as const);

  async send(...calls: [string, object?][]) {
    const text = calls.map(([name, input = {}]) => `browser: ${name} ${JSON.stringify(input)}`).join('\n');
    if (this.chatId) await Agent.ask(this.web, 'sendMessage', { chatId: this.chatId, text });
    else ({ chatId: this.chatId } = (await Agent.ask(this.web, 'startChat', { projectId: this.web.p, agentId: 'fake', modelId: 'fake-large', effortId: null, modeId: this.modeId, text })) as { chatId: string });
    this.turns++;
  }

  private turns = 0;
  private get chat() {
    return Agent.state.chats.get(this.chatId);
  }

  get approvals() {
    return this.chat?.items.filter((item): item is ApprovalItem => item.kind === 'approval') ?? [];
  }

  get steps() {
    return this.chat?.items.filter((item): item is StepItem => item.kind === 'step' && item.action === 'web') ?? [];
  }

  /** The answer to each call of this turn. */
  async over(): Promise<string[]> {
    await expect.poll(() => this.chat?.turns.length === this.turns && this.chat.turns.at(-1)!.state, { timeout: 30_000 }).toBe('done');
    const { id } = this.chat!.turns.at(-1)!;
    return this.chat!.items.flatMap((item) => (item.kind === 'text' && item.from === 'agent' && item.turnId === id ? [item.text] : []));
  }

  /** Waits for the question, and answers it. */
  async answer(allowed: boolean): Promise<ApprovalItem> {
    const open = () => this.approvals.find(({ state }) => state === 'open');
    await expect.poll(() => open()?.title, { timeout: 20_000 }).toBeTruthy();
    const { id: itemId, turnId } = open()!;
    const asked = open()!;
    await Agent.ask(this.web, 'answerApproval', { chatId: this.chatId, turnId, itemId, allowed, forProject: false });
    await expect.poll(() => this.approvals.find(({ id }) => id === itemId)!.state).toBe('answered');
    return asked;
  }

  async do(...calls: [string, object?][]) {
    await this.send(...calls);
    return this.over();
  }

  page = async (): Promise<Shown> => (await this.web.ask('pages', {})).pages.find((one) => one.chatId === this.chatId)!;
}

/** The number of the line with this in it. */
export const numberOf = (outline: string, part: string) => Number(new RegExp(`\\[(\\d+)\\] [^\\n]*${part}`).exec(outline)?.[1] ?? NaN);
export const site = (web: Browsing, host = 'outside.test') => new URL(web.at('/', host)).host;
