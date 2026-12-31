import { z } from 'zod';
import { homedir } from 'node:os';
import type { AgentTool, ToolAnswer } from '../../plugin-api/index.ts';
import { ProblemError, Strength, toProblem } from '../../protocol/index.ts';
import { fitWords, LONGEST_WHY } from '../fit.ts';
import { GIT_ACTIONS } from '../git-tool.ts';
import { logFault } from '../log.ts';
import { isInside } from '../paths.ts';
import type { TeamCalls, TurnEvents, TurnInput, TurnRepository } from './agent.ts';

export type PuffinTool = AgentTool;

const define = <Shape extends z.ZodRawShape>(name: string, description: string, input: Shape, call: (request: z.infer<z.ZodObject<Shape>>) => Promise<string>): PuffinTool => ({
  name,
  description,
  input,
  call,
});

/** Which repository a tool is for. Only asked when there are several. */
const REPOSITORY = { repository: z.string().min(1).nullable().default(null).describe('The folder of the repository. Leave out for the first one, where you started.') };

export const ofRepository = (all: TurnRepository[]) => (all.length > 1 ? REPOSITORY : {}) as typeof REPOSITORY;

export function idOf(repositories: TurnRepository[], given: string | null | undefined): string | undefined {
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
    `Proposes a message for the commit that Puffin makes later, when the user accepts your work, and a name in case they want it on a new branch. It commits nothing: when the user asks you to commit, do that with git. Call it once, at the end of every turn in which you changed files, and with several repositories for each that you changed. Message and name are about all of your work that the user did not accept yet, not only that of this turn. Follow the style of the newest commits, also in language.`,
    {
      message: z.string().trim().min(1).describe('A first line of at most 72 characters that says what changes, and only when it needs a reason an empty line and a short text.'),
      branch: z.string().optional().describe('Always give it: a name for a new branch with this work, at most 60 characters. Follow the way the branches of the user are called, such as fix/... or feature/..., with the number of the issue when they do that and you know it. Without such a way: two to five plain words with dashes that say what changes. The same name for every repository. You need not make the branch.'),
      ...REPOSITORY, // Always, because one can be added while the agent works.
    },
    ({ message, branch, repository }) => {
      events.commitMessage(message, idOf(repositories, repository), branch);
      return Promise.resolve('The user sees this proposal with your work, and can change it. Do not repeat it in your answer. Nothing was committed.');
    },
  );

/** In a chat with copies. Someone in a team needs neither: only the lead speaks to the user, and its work is one result. */
export const copyTools = (events: TurnEvents, input: TurnInput, onAdded: (repository: TurnRepository) => string | Promise<string>): PuffinTool[] =>
  isMember(input) || input.isLook ? [] : [messageTool(events, input), ...(input.isAlone ? [] : [repositoryTool(events, input, onAdded)])];

/** A worker or reviewer in a team. */
export const isMember = ({ team }: Pick<TurnInput, 'team'>) => team?.role === 'worker' || team?.role === 'reviewer';

const TEXT = z.string().trim().min(1);

/** When a lead brings a team. Tried with real turns: without the words about size it did all of a small project alone, also what others could misuse. */
const WHEN = (startsItself: boolean) => [
  `Use it when the user asks for something new that takes different skills: people get a screen or flow for it, and it also changes what is kept or who can reach what. Also for large parts that can be done side by side. ${startsItself ? 'Start it' : 'Read what you need, and propose it'} before you change files.`,
  startsItself ? 'Not when the project is so small that you would be done sooner.' : 'That the project is small, or that you could do it alone, is no reason to leave it out.',
  'Do not use it for one part, such as a fix, a setting or one small screen, or when the user wants you to do it alone: then do it yourself.',
].join(' ');

/** What the agent of this turn can do with a team, by its role. All names begin with "team_", but for the one that asks the user. */
export function teamTools(team: TeamCalls | null): PuffinTool[] {
  if (!team) return [];
  const say = (work: () => string) => Promise.resolve().then(work);
  const message = define(
    'team_message',
    'Writes to others in your team, by their names. Only write what they need for their work, such as an interface that changed. Never ask how far someone is, and do not thank: Puffin tells everyone what is done.',
    {
      to: z.array(TEXT).min(1).describe('Names in the team. The lead is “Lead”.'),
      text: TEXT,
      needs_answer: z.boolean().default(false).describe('Wakes them. Without it they read it when they work again, which is usually enough.'),
    },
    ({ to, text, needs_answer: needsAnswer }) => say(() => team.message({ to, text, needsAnswer })),
  );
  const askLead = define('team_ask_lead', 'Asks the lead something that you cannot go on without and cannot find out yourself. End your turn after it: the answer begins the next one.', { question: TEXT }, ({ question }) => say(() => team.askLead(question)));
  const TASKS = z.array(z.object({
    title: TEXT.describe('A few words, and different for each.'),
    text: TEXT.describe('Everything the worker has to know. It does not see this conversation: name the files, the interfaces with the other tasks, what the user wants, and when it is done. When it needs a file that the user added, write the whole path: then it gets that file.'),
    worker: TEXT.describe(team.role === 'none' ? 'The name of a specialist that may change files. It does its tasks one by one and remembers them. For two of the same kind side by side: “Frontend” and “Frontend 2”.' : 'The name of the worker.'),
    why: z.string().trim().max(60).optional().describe('For the user, in a few words: why this one does it.'),
    after: z.array(TEXT).default([]).describe('Titles of the tasks that have to be done before it can begin. As few as possible.'),
  })).default([]);
  const list = (all: TeamCalls['specialists']) => all.map(({ name, line, has }) => `\n- ${name}: ${line}${has ? ` [Now: ${has}]` : ''}`).join('');
  const fit = (onlyDown: boolean) => z.array(z.object({
    who: TEXT.describe('The name of a worker or reviewer in this plan, as in its tasks. A reviewer of the same specialist as a worker has a 2 behind it.'),
    model: Strength.nullish().describe('The strongest model of its agent, or the everyday one.'),
    effort: z.string().trim().nullish().describe('One that the list says for it.'),
    why: TEXT.max(LONGEST_WHY).describe('For the user, in a few words: why.'),
  })).default([]).describe(`Another model or effort than one has, for one worker or reviewer and all its tasks. ${fitWords(onlyDown)}`);
  const builders = team.specialists.filter(({ mayChange }) => mayChange);
  const others = team.specialists.filter(({ mayChange }) => !mayChange);
  switch (team.role) {
    case 'none':
      if (!team.specialists.length) return [];
      return [define(
        'propose_team',
        [
          `${team.startsItself ? 'Lets' : 'Proposes to the user that'} several specialists do this work, each in a copy of its own, with you as their lead.`,
          `Every one of them has to read the project again, so a team costs several times as much as you alone.${team.startsItself || team.onlyAsked ? '' : ' The user weighs that on the card, not you, and a no costs nothing.'}`,
          team.onlyAsked ? 'Use it only when the user asked for a team, or for a specialist to do the work.' : WHEN(team.startsItself),
          `${team.startsItself ? 'It starts at once: the user chose not to be asked, and can stop it.' : 'The user sees the plan and says yes or no.'} When they only want a review of the work that is there, give no tasks.`,
          ...(builders.length ? [`For tasks there are:${list(builders)}`] : []),
          ...(others.length ? [`These only read, so they can only be reviewers:${list(others)}`] : []),
        ].join('\n'),
        {
          reason: TEXT.describe(`For the user, in one or two sentences: why this needs more than one. When they asked for a team and you alone would be done sooner, say that, and that a team costs several times as much. Which agent each one gets is not up to you${team.startsItself ? '' : ', and the user can change model and effort on the card'}.`),
          tasks: TASKS.describe('At most 8, for at most 4 who build. Tasks at the same time should not change the same files.'),
          reviewers: z.array(z.object({ specialist: TEXT, why: z.string().trim().max(60).optional().describe('For the user, in a few words.') })).default([]).describe('Who looks at all the work at the end, at most 2. Leave out for only the usual one. Add one for what it is good at, when something can really go wrong there.'),
          fit: fit(team.startsItself),
          user_words: z.string().trim().nullable().default(null).describe('When the user asked for a team, a review or a specialist: the words with which they did, copied exactly.'),
        },
        ({ user_words: userWords, ...plan }) => team.propose({ ...plan, userWords }),
      )];
    case 'lead':
      return [
        message,
        define(
          'team_change_tasks',
          'Changes what your team has to do, when the plan turns out wrong. Only within the workers that the user agreed to. Work that is in your copy already stays: for that, add a task that changes it.',
          {
            add: TASKS.describe('New tasks. They can wait for tasks that are there already.'),
            drop: z.array(TEXT).default([]).describe('Titles of tasks that nobody has to do any more. Their worker is stopped, and what it did for them is not used.'),
            give: z.array(z.object({ task: TEXT.describe('Its title.'), worker: TEXT.describe('Who does it now.') })).default([]).describe('Tasks that have not begun, for another worker.'),
          },
          (change) => say(() => team.changeTasks(change)),
        ),
        define(
          'propose_team',
          `Asks the user for more specialists in your team. Only when the work cannot go on well with those that are there: every one costs about as much as you do. Until the user answers, nothing comes into your copy. There are:${list(builders)}`,
          {
            reason: TEXT.describe('For the user, in one or two sentences: why the team needs them.'),
            tasks: TASKS.describe('At least one for somebody who is not in the team yet: use the name of the specialist as worker, or such as “Frontend 2” for a second one. With those that are there, at most 4 who build.'),
            fit: fit(false),
          },
          (plan) => team.propose(plan),
        ),
      ];
    case 'worker':
      return [
        define('team_hand_in', 'Hands in your task when it is done. Puffin then brings your work together with that of the others and runs the tests, so do not wait for them. End your turn after it.', { summary: TEXT.describe('For the lead and for tasks that wait for this one: what is there now and how to use it. Nothing about how you got there. A design goes in here as a whole. At most 8,000 characters.') }, ({ summary }) => say(() => team.handIn(summary))),
        askLead,
        message,
      ];
    case 'reviewer':
      return [
        define(
          'team_review',
          'Gives your review, once, when you looked at everything. Only name what is wrong or missing in the work and matters to the user: what does not work, gets lost, or was asked and is not there. No matters of taste. Each finding goes back to its worker. When you could not check something that matters, such as tests that cannot run where you are, first tell the lead with team_message, in a sentence or two that needs no answer.',
          { findings: z.array(z.object({ task: TEXT.describe('The title of the task that it is about.'), text: TEXT.describe('What is wrong, where (file and line), and how you know.') })).describe('Empty when all is well.') },
          ({ findings }) => say(() => team.review(findings)),
        ),
        askLead,
        message,
      ];
  }
}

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
