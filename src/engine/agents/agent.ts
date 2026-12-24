import type { Agent, QuestionItem, ResultItem, StepItem } from '../../protocol/index.ts';

/** What the engine asks of an agent. There is one of these per kind of agent. */
export interface AgentAdapter {
  /** What is on this computer: the models, or the problem that makes it unusable. */
  describe(): Promise<Agent>;
  /**
   * Does one turn. Resolves when the agent is finished and throws when it fails; a ProblemError
   * reaches the user as it is. After `signal` aborts it must end soon, in either way.
   */
  run(turn: TurnInput, events: TurnEvents): Promise<void>;
}

export interface TurnInput {
  /** Null to go on with the turn that was broken off. */
  prompt: string | null;
  folder: string;
  modelId: string;
  effortId: string | null;
  signal: AbortSignal;
}

export type Step = Pick<StepItem, 'action' | 'title' | 'detail' | 'output' | 'state'>;
export type Question = Pick<QuestionItem, 'question' | 'options' | 'multiple'>;
export type Answer = NonNullable<QuestionItem['answer']>;

/** What an agent tells the engine during a turn. Keys are the agent's own, and only need to be unique in the turn. */
export interface TurnEvents {
  /** Adds to the text with this key. A new key starts a new text. */
  text(key: string, piece: string): void;
  /** Shows a step, or replaces it when the key was used before. */
  step(key: string, step: Step): void;
  /** Waits for the user. Rejects when the turn is stopped. */
  approve(ask: { title: string; detail: string; reason: string | null }): Promise<boolean>;
  /** Waits for the user. Rejects when the turn is stopped. */
  ask(question: Question): Promise<Answer>;
  /** The files this turn changed. */
  result(files: ResultItem['files']): void;
}
