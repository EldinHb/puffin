import type { GitRequest } from '../git-tool.ts';
import type { PushRequest } from '../push.ts';
import type { Agent, QuestionItem, ResultItem, StepItem, Usage } from '../../protocol/index.ts';

/** What the engine asks of an agent. There is one of these per kind of agent. */
export interface AgentAdapter {
  /** What is on this computer: the models, or the problem that makes it unusable. */
  describe(process: (pid: number) => void): Promise<Agent>;
  /**
   * Does one turn. Resolves when the agent is finished and throws when it fails; a ProblemError
   * reaches the user as it is. After `signal` aborts it must end soon: it throws when that cut the
   * work off, and resolves when the work was finished anyway.
   */
  run(turn: TurnInput, events: TurnEvents): Promise<void>;
}

/** What a yes to a network address means. */
export const ADDRESS_REASON =
  'This address could receive a push, a post or your files. A yes covers every port of it. Allow it once, and every command can use it until this turn ends. Allow it for this project, and every command in this project can use it without a question, until you take it back.';

export interface TurnInput {
  /** Null to go on with the turn that was broken off. */
  prompt: string | null;
  /** Where the agent works: the chat's own copy, or the project's folder. */
  folder: string;
  /** The top of the git repository that the folder is in, or null. */
  repository: string | null;
  /** False when what the agent changes in this turn cannot be got back, so that it has to ask more. */
  hasCheckpoint: boolean;
  /**
   * Other projects of the user inside this folder, with their Claude settings when those are trusted.
   * This agent may not change how they work.
   */
  innerProjects: { folder: string; settings: string[] }[];
  modelId: string;
  effortId: string | null;
  /** What `session` was last told in this chat, so that the agent remembers what was said. */
  session: string | null;
  /** The Claude settings of the project, exactly as the user trusted them. A later one wins. */
  projectSettings: string[];
  signal: AbortSignal;
}

export type Step = Pick<StepItem, 'action' | 'title' | 'detail' | 'output' | 'state'> & { note?: string | null; helper?: string | null };
export type Question = Pick<QuestionItem, 'question' | 'options' | 'multiple'>;
export type Answer = NonNullable<QuestionItem['answer']>;

/** What an agent tells the engine during a turn. Keys are the agent's own, and only need to be unique in the turn. */
export interface TurnEvents {
  /** Adds to the text with this key. A new key starts a new text. */
  text(key: string, piece: string): void;
  /** Shows a step, or replaces it when the key was used before. */
  step(key: string, step: Step): void;
  /**
   * Waits for the user. Rejects when the turn is stopped. With a network address there is no question
   * when the user allowed it before, in this turn or for this project.
   */
  approve(ask: { title: string; detail: string; reason: string | null; note?: string | null; helper?: string | null; address?: string }): Promise<boolean>;
  /** Waits for the user. Rejects when the turn is stopped. */
  ask(question: Question): Promise<Answer>;
  /** The agent's name for this conversation. Null when its memory of it is gone. */
  session(id: string | null): void;
  /**
   * Asks the engine to push, which asks the user. Resolves to what the agent should know about it.
   * Throws a ProblemError when it is not possible.
   */
  push(request: PushRequest): Promise<string>;
  /**
   * Lets the engine change git's settings, which commands cannot. It asks the user where needed. A new
   * worktree is a folder that the agent may work in from now on. Throws like `push`.
   */
  git(request: GitRequest): Promise<{ text: string; worktree: string | null }>;
  /** The process that does this turn. Call it before that process can do anything, so that it can always be ended. */
  process(pid: number): void;
  /** For the scripted agent in a chat without a copy. The engine itself finds out what a real one changed. */
  result(files: ResultItem['files']): void;
  /**
   * What the turn used up to now, not what was added. Tell it after each call of the model when you
   * can: when the chat reaches its limit, the engine aborts `signal` from inside this call.
   */
  usage(usage: Usage): void;
  /**
   * What the user wrote since the turn began. Taking it means the agent has it now. An agent that
   * cannot take messages during a turn never calls this; they are sent when the turn ends.
   */
  takeMessages(): string[];
}
