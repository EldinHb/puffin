import { z } from 'zod';
import { homedir } from 'node:os';
import type { AgentTool, ToolAnswer } from '../../plugin-api/index.ts';
import { ProblemError, toProblem } from '../../protocol/index.ts';
import { GIT_ACTIONS } from '../git-tool.ts';
import { logFault } from '../log.ts';
import { isInside } from '../paths.ts';
import type { TurnEvents, TurnInput, TurnRepository } from './agent.ts';

export type PuffinTool = AgentTool;

const define = <Shape extends z.ZodRawShape>(name: string, description: string, input: Shape, call: (request: z.infer<z.ZodObject<Shape>>) => Promise<string>): PuffinTool => ({
  name,
  description,
  input,
  call,
});

/** Which repository a tool is for. Only asked when there are several. */
const REPOSITORY = { repository: z.string().min(1).nullable().default(null).describe('The folder of the repository. Leave out for the first one, where you started.') };

const ofRepository = (all: TurnRepository[]) => (all.length > 1 ? REPOSITORY : {}) as typeof REPOSITORY;

function idOf(repositories: TurnRepository[], given: string | null | undefined): string | undefined {
  if (!given) return undefined;
  const found = repositories.find(({ folder, repository, name }) => name === given || isInside(repository ?? folder, given));
  if (!found) throw new ProblemError('not-found', `${given} is not one of your repositories: ${repositories.map(({ folder }) => folder).join(', ')}.`);
  return found.id;
}

/** What commands cannot do in the sandbox. The engine does it, and asks the user. */
export const gitTools = (events: TurnEvents, addWorktree: (path: string) => Promise<void>, repositories: TurnRepository[] = []): PuffinTool[] => [
  define(
    'push',
    'Pushes one branch to its remote, after the user agreed. Commit first. Only sends commits, and the LFS files in them: no tags, and no pull request.',
    {
      branch: z.string().min(1).nullable().default(null).describe('The local branch. Leave out for the current one.'),
      remote: z.string().min(1).nullable().default(null).describe('The name of the remote. Leave out for the one that belongs to the branch.'),
      force: z.boolean().default(false).describe('Overwrites the branch on the remote. Only when the user asked for that.'),
      ...ofRepository(repositories),
    },
    ({ repository, ...request }) => events.push(request, idOf(repositories, repository)),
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
      ...ofRepository(repositories),
    },
    async ({ repository, ...request }) => {
      const { text, worktree } = await events.git(request, idOf(repositories, repository));
      if (worktree) await addWorktree(worktree);
      return text;
    },
  ),
];

/** Said to a helper agent, whose question nobody could place. */
export const ONLY_MAIN = 'Only the main agent can ask for a repository. Say in your answer which one you need.';

/** For a chat with copies. `onAdded` is called when there is a new one, and the text tells the agent when it can use it. */
export const repositoryTool = (events: TurnEvents, { repositories }: Pick<TurnInput, 'repositories'>, onAdded: (repository: TurnRepository) => string | Promise<string>): PuffinTool =>
  define(
    'add_repository',
    'Asks the user to add another git repository on this computer to your work, when you cannot do the task without it. You get a copy of it to work in. Use this instead of asking for a path in words, also when you only have to read it. Look for its folder beside the folder of the user, not beside your copy.',
    {
      folder: z.string().min(1).describe('Its folder on this computer, as an absolute path.'),
      access: z.enum(['change', 'read']).default('change').describe('Ask only to read when you need not change it.'),
      reason: z.string().min(1).describe('For the user: why you need it, in one sentence.'),
    },
    async ({ folder, access, reason }) => {
      const known = repositories.map(({ id }) => id);
      const added = await events.repository({ folder: folder.replace(/^~(?=\/|$)/, homedir()), access, note: reason });
      if (!added) return 'The user did not add this repository. Go on without it, or say what you cannot do.';
      return known.includes(added.id) ? `You already have it, in ${added.folder}.` : onAdded(added);
    },
  );

/** For a chat with copies. */
export const messageTool = (events: TurnEvents, { repositories }: Pick<TurnInput, 'repositories'>): PuffinTool =>
  define(
    'propose_commit_message',
    `Proposes a message for the commit that Puffin makes later, when the user accepts your work. It commits nothing: when the user asks you to commit, do that with git. Call it once, at the end of every turn in which you changed files, and with several repositories for each that you changed. It describes all of your work that the user did not accept yet, not only that of this turn. Follow the style of the newest commits, also in language.`,
    {
      message: z.string().trim().min(1).describe('A first line of at most 72 characters that says what changes, and only when it needs a reason an empty line and a short text.'),
      ...REPOSITORY, // Always, because one can be added while the agent works.
    },
    ({ message, repository }) => {
      events.commitMessage(message, idOf(repositories, repository));
      return Promise.resolve('The user sees this proposal with your work, and can change it. Do not repeat it in your answer. Nothing was committed.');
    },
  );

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
export async function answer(name: string, work: () => Promise<string | ToolAnswer>) {
  try {
    const given = await work();
    const { text, picture } = typeof given === 'string' ? { text: given, picture: null } : given;
    const [, mimeType, data] = /^data:([^;]+);base64,(.+)$/s.exec(picture ?? '') ?? [];
    return { content: [{ type: 'text' as const, text }, ...(data ? [{ type: 'image' as const, data, mimeType: mimeType! }] : [])] };
  } catch (error) {
    const { message, fix } = toProblem(error);
    if (!(error instanceof ProblemError)) logFault(`the tool ${name}`, error);
    return { isError: true, content: [{ type: 'text' as const, text: [message, fix].filter(Boolean).join(' ') }] };
  }
}
