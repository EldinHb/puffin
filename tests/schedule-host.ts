import type { Host } from '../src/plugin-api/index.ts';
import { ProblemError, type Agent, type Problem, type Turn } from '../src/protocol/index.ts';
import { schedulesPlugin, type Clock } from '../src/plugins/schedules/engine.ts';
import type { Schedule, When, Run } from '../src/plugins/schedules/contract.ts';
import { momentOf, wallAt } from '../src/plugins/schedules/when.ts';

/** What the plugin of schedules has around it, with a clock, chats and faults that a test plays. */
export class World {
  at: number;
  zone = 'Europe/Amsterdam';
  readonly data = new Map<string, string>();
  /** By message. */
  readonly chats = new Map<string, { id: string; title: string; text: string; modeId?: string; startedAt: number; wall: string }>();
  readonly doing = new Map<string, 'working' | 'asking'>();
  readonly ends = new Map<string, (() => void)[]>();
  projects = new Set(['p']);
  folder = '/';
  problem: Problem | null = null;
  /** What the agent says about signing in when it is asked. */
  saysNo: Problem | null = null;
  signInAsks = 0;
  /** By chat, why its last turn failed. */
  readonly failures = new Map<string, Problem>();
  noCopy: Problem | null = null;
  /** Happens while the next start is under way, before its chat is there. */
  meanwhile: (() => unknown) | null = null;
  /** The same, while it looks for the agent of a schedule. */
  whileLooking: (() => unknown) | null = null;
  isKnown = true;
  asked = 0;
  /** Thrown by the next start, before or after its chat is there. */
  breaks: { when: 'before' | 'after'; error: unknown } | null = null;
  readonly faults: unknown[] = [];
  look!: () => Promise<void>;
  /** The user comes back to the window. */
  userIsHere!: () => void;
  /** The engine hears a yes from the agent. */
  signedIn!: (agentId: string) => void;
  half!: ReturnType<ReturnType<typeof schedulesPlugin>['start']>;
  shown: Schedule[] = [];

  constructor(instant: string) {
    this.at = Date.parse(instant);
    this.begin();
  }

  /** Also after a crash: only what was stored is there. */
  begin() {
    const clock: Clock = { now: () => this.at, zone: () => this.zone, every: (look) => ((this.look = look), () => {}) };
    this.half = schedulesPlugin(clock).start(this.host());
    void this.half.topics.list({}, ({ schedules }) => (this.shown = schedules), () => {});
  }

  wall = () => momentOf(wallAt(this.at, this.zone));

  async make(when: When, isOn = true, more: object = {}) {
    const { scheduleId } = await this.half.calls.save({ name: 'Packages', text: 'Look for old packages', projectId: 'p', agentId: 'fake', modelId: 'm', effortId: null, modeId: 'edits', limit: null, when, ...more });
    if (isOn) await this.half.calls.turn({ scheduleId, isOn: true });
    return scheduleId;
  }

  /** The computer is awake for so long. */
  async awake(seconds = 60) {
    for (let gone = 0; gone < seconds; gone += 15) {
      this.at += 15_000;
      await this.look();
    }
  }

  async asleepUntil(instant: string) {
    this.at = Date.parse(instant);
    await this.look();
    await this.awake();
  }

  end(chatId: string) {
    this.doing.delete(chatId);
    for (const tell of this.ends.get(chatId) ?? []) tell();
    this.ends.delete(chatId);
  }

  runs(scheduleId: string): Run[] {
    let found: Run[] = [];
    void this.half.topics.runs({ scheduleId }, ({ runs }) => (found = runs), () => {});
    return found;
  }

  started = () => [...this.chats.values()].map(({ title, wall }) => `${title} at ${wall.slice(5)}`);

  private host(): Host {
    const agent = () => ({ id: 'fake', name: 'Fake', models: [{ id: 'm', withoutModes: [] }], modes: [{ id: 'edits', kind: 'edits' }, { id: 'full', kind: 'full' }], problem: this.problem }) as unknown as Agent;
    const parts = {
      store: {
        get: (key: string) => (this.data.has(key) ? (JSON.parse(this.data.get(key)!) as unknown) : undefined),
        list: (start: string) => [...this.data].filter(([key]) => key.startsWith(start)).map(([key, value]) => ({ key, value: JSON.parse(value) as unknown })),
        write: (changes: Record<string, unknown>) => Object.entries(changes).forEach(([key, value]) => (value === undefined ? this.data.delete(key) : this.data.set(key, JSON.stringify(value)))),
      },
      fault: (_: string, error: unknown) => this.faults.push(error),
      changed: () => {},
      onUser: (tell: () => void) => ((this.userIsHere = tell), () => {}),
      onSignedIn: (tell: (agentId: string) => void) => ((this.signedIn = tell), () => {}),
      repositories: () => [{ id: 'r', folder: this.folder }],
      project: (id: string) => (this.projects.has(id) ? { id, repositories: [{ repositoryId: 'r', access: 'change' }] } : undefined),
      agents: { get: () => (this.isKnown ? agent() : undefined), lookAgain: async () => {
        this.asked++;
        const act = this.whileLooking;
        this.whileLooking = null;
        await act?.();
      } },
      chats: {
        of: (messageId: string) => this.chats.get(messageId)?.id,
        signedOut: () => {
          this.signInAsks++;
          return Promise.resolve(this.saysNo);
        },
        cannotCopy: () => Promise.resolve(this.noCopy),
        now: (chatId: string) => this.doing.get(chatId) ?? 'still',
        atWork: () => new Map(this.doing),
        start: async ({ messageId, text, modeId }: { messageId: string; text: string; modeId?: string }, { title, mayStart }: { title: string; mayStart?: () => boolean }) => {
          const { meanwhile } = this;
          this.meanwhile = null;
          await meanwhile?.();
          if (mayStart && !mayStart()) throw new ProblemError('busy', 'It is not wanted any more.');
          const { breaks } = this;
          this.breaks = null;
          if (breaks?.when === 'before') throw breaks.error;
          if (this.chats.has(messageId)) throw new Error('The same message came twice.');
          const id = `chat-${this.chats.size}`;
          this.chats.set(messageId, { id, title, text, modeId, startedAt: this.at, wall: this.wall() });
          this.doing.set(id, 'working');
          if (breaks) throw breaks.error;
          return id;
        },
        afterTurn: (chatId: string) => !this.doing.has(chatId) ? Promise.resolve({ problem: this.failures.get(chatId) ?? null } as Turn) : new Promise<Turn>((resolve) => this.ends.set(chatId, [...(this.ends.get(chatId) ?? []), () => resolve({} as Turn)])),
      },
    };
    return parts as unknown as Host;
  }
}

export const notTrusted = () => new ProblemError('not-trusted', 'You have not said yet whether you trust garden.');
