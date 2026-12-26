import type { Problem } from '../../protocol/index.ts';

/** So many noes are taken for a mistake of the agent that is over soon. After that it is asked less and less often. */
const NOES = 3;
/** The longest time between two looks, in the shortest. */
const LONGEST = 10;

interface Answer {
  problem: Problem | null;
  at: number;
  /** Until then a no is not asked again. */
  askAt: number;
  noes: number;
}

/** Whether somebody is signed in to an agent. Asking can start its program, so everything that waits for the same agent shares one answer. */
export class SignIns {
  private readonly answers = new Map<string, Answer>();
  private readonly asking = new Map<string, Promise<Answer>>();
  private readonly signedOut: (agentId: string) => Promise<Problem | null>;
  private readonly short: number;

  constructor(signedOut: (agentId: string) => Promise<Problem | null>, short: number) {
    this.signedOut = signedOut;
    this.short = short;
  }

  /** A yes is asked again each time, unless it may be this old. */
  async ask(agentId: string, yesMayBe = 0): Promise<Answer> {
    const known = this.answers.get(agentId);
    if (known && Date.now() < (known.problem ? known.askAt : known.at + yesMayBe)) return known;
    const asking = this.asking.get(agentId) ?? this.askNow(agentId).finally(() => this.asking.delete(agentId));
    this.asking.set(agentId, asking);
    return asking;
  }

  private async askNow(agentId: string): Promise<Answer> {
    const problem = await this.signedOut(agentId);
    const noes = problem ? (this.answers.get(agentId)?.noes ?? 0) + 1 : 0;
    const at = Date.now();
    const answer = { problem, at, askAt: at + this.short * Math.min(LONGEST, 2 ** Math.max(0, noes - NOES)), noes };
    this.answers.set(agentId, answer);
    return answer;
  }

  /** The user is here and may have signed in, so a no is asked again now, but not at each click. */
  hurry() {
    for (const answer of this.answers.values()) Object.assign(answer, { noes: 0, askAt: Math.min(answer.askAt, answer.at + this.short / 6) });
  }

  /** It said yes when something else asked. */
  forget(agentId: string) {
    this.answers.delete(agentId);
  }

  /** When asking gives something new. */
  nextFor(agentId: string): number {
    const known = this.answers.get(agentId);
    return known?.problem ? known.askAt : 0;
  }
}
