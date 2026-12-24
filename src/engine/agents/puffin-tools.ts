import { z } from 'zod';
import { ProblemError, toProblem } from '../../protocol/index.ts';
import { GIT_ACTIONS } from '../git-tool.ts';
import { logFault } from '../log.ts';
import type { TurnEvents } from './agent.ts';

/** A tool that an agent gets from Puffin. `call` may trust that its request fits `input`. */
export interface PuffinTool {
  name: string;
  description: string;
  input: z.ZodRawShape;
  call: (request: never) => Promise<string>;
}

const define = <Shape extends z.ZodRawShape>(name: string, description: string, input: Shape, call: (request: z.infer<z.ZodObject<Shape>>) => Promise<string>): PuffinTool => ({
  name,
  description,
  input,
  call,
});

/** What commands cannot do in the sandbox. The engine does it, and asks the user. */
export const gitTools = (events: TurnEvents, addWorktree: (path: string) => Promise<void>): PuffinTool[] => [
  define(
    'push',
    'Pushes one branch to its remote, after the user agreed. Commit first. Only sends commits, and the LFS files in them: no tags, and no pull request.',
    {
      branch: z.string().min(1).nullable().default(null).describe('The local branch. Leave out for the current one.'),
      remote: z.string().min(1).nullable().default(null).describe('The name of the remote. Leave out for the one that belongs to the branch.'),
      force: z.boolean().default(false).describe('Overwrites the branch on the remote. Only when the user asked for that.'),
    },
    (request) => events.push(request),
  ),
  define(
    'git',
    `Changes git's settings of this project, which commands cannot do. Actions:
- follow: lets the branch (or the current one) follow the remote branch in value, such as origin/main. A branch made from a remote one follows it by itself.
- rename-branch: gives the branch (or the current one) the new name.
- add-remote, change-remote: the remote name gets the address in value. remove-remote: removes the remote name.
- set: gives the setting name, such as user.email, the value.
- add-worktree: a worktree inside the project for the branch, which is made when it does not exist. The folder in value can be left out.
- remove-worktree: removes the worktree in the folder value.`,
    {
      action: z.enum(GIT_ACTIONS),
      name: z.string().min(1).nullable().default(null),
      branch: z.string().min(1).nullable().default(null),
      value: z.string().min(1).nullable().default(null),
    },
    async (request) => {
      const { text, worktree } = await events.git(request);
      if (worktree) await addWorktree(worktree);
      return text;
    },
  ),
];

/** For agents without a tool of their own for it. */
export const askTool = (events: TurnEvents): PuffinTool =>
  define(
    'ask_user',
    'Asks the user a question and waits for the answer. Use it when you cannot go on well without a choice that only the user can make.',
    {
      question: z.string().min(1),
      options: z.array(z.object({ label: z.string().min(1), description: z.string().nullable().default(null) })).default([]).describe('Answers to choose from. The user can always write another one.'),
      multiple: z.boolean().default(false).describe('The user may choose more than one.'),
    },
    async (question) => {
      const { choices, text } = await events.ask(question);
      return [...choices, ...(text ? [text] : [])].join(', ') || 'The user gave no answer.';
    },
  );

/** What a tool gives back to the agent, also when it fails. */
export async function answer(name: string, work: () => Promise<string>) {
  try {
    return { content: [{ type: 'text' as const, text: await work() }] };
  } catch (error) {
    const { message, fix } = toProblem(error);
    if (!(error instanceof ProblemError)) logFault(`the tool ${name}`, error);
    return { isError: true, content: [{ type: 'text' as const, text: [message, fix].filter(Boolean).join(' ') }] };
  }
}
