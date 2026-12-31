import { z } from 'zod';
import type { AgentTool } from '../plugin-api/index.ts';
import { backCommands, MOST_OLD_BRANCHES, ProblemError, visible, type OldBranches, type Params, type Result } from '../protocol/index.ts';
import type { TurnRepository } from './agents/agent.ts';
import { idOf, ofRepository } from './agents/puffin-tools.ts';
import { isSharedName } from './chat-branches.ts';

// The tools with which an agent cleans up old branches of the user, which commands in its copy do not reach. What goes is asked first, but not in
// Full access, and it is exactly what the question named.

/** What the chat does for them. */
export interface BranchCalls {
  /** Whether the chat may change this repository now. */
  mayChange(repositoryId: string): boolean;
  list(repositoryId: string): Promise<OldBranches>;
  /** The chat works in Full access, so nobody is asked. */
  asksNothing(): boolean;
  /** Puts the question in the chat and waits for the answer. Rejects when the turn is stopped. */
  ask(repositoryId: string, question: { title: string; detail: string; reason: string }): Promise<boolean>;
  remove(params: Params<'removeBranches'>, by: 'yes' | 'itself'): Promise<Result<'removeBranches'>>;
}

type Row = OldBranches['branches'][number];
type Side = NonNullable<Row['here']>;
type Where = 'here' | 'there';
type Plan = Params<'removeBranches'>['branches'];

const PLACES = { here: ['here'], remote: ['there'], both: ['here', 'there'] } as const satisfies Record<string, Where[]>;

const many = (count: number, one: string, more = `${one}es`) => `${count} ${count === 1 ? one : more}`;
const trunkOf = ({ trunk }: OldBranches) => (trunk === null ? 'the default branch' : visible(trunk));
const remoteOf = ({ remote }: OldBranches) => (remote ? visible(remote.name) : 'a remote');
const placeOf = (list: OldBranches, where: Where) => (where === 'here' ? 'on this computer' : `on ${remoteOf(list)}`);

/** What the default branch does not have of a side. Null when it has all. */
function lacks(list: OldBranches, { isIn, own }: Side): string | null {
  if (isIn) return null;
  return own ? `${many(own, 'commit', 'commits')} that ${trunkOf(list)} does not have` : `not known whether ${trunkOf(list)} has all of it`;
}

function lineOf(list: OldBranches, { name, here, there, pull }: Row): string {
  const side = (where: Where, one: Side | null) => one && `${where === 'here' ? 'here' : `on ${remoteOf(list)}`}: ${lacks(list, one) ?? `${trunkOf(list)} has all of it`}${one.stays ? `, stays: ${one.stays}` : ''}`;
  const pulled = pull ? ` Pull request #${pull.number} is ${pull.state}.` : '';
  return `- ${visible(name)} — ${[side('here', here), side('there', there)].filter(Boolean).join('; ')}.${pulled}`;
}

function listOf(list: OldBranches, repository: string): string {
  const { remote, branches, more, problem } = list;
  return [
    `Branches of ${repository} that can be old, the newest first. The default branch and branches that people share are not among them. "here" is the user’s own repository on this computer, not your copy.`,
    remote ? `The remote is ${visible(remote.name)}, at ${visible(remote.address)}.` : 'There is no remote.',
    ...(problem ? [`${problem.message} ${problem.fix ?? ''}`.trim()] : []),
    ...(branches.length ? branches.map((row) => lineOf(list, row)) : ['There are none.']),
    ...(more ? [`${many(more, 'more branch is', 'more branches are')} not listed.`] : []),
  ].join('\n');
}

/** What would go of these names, and why the rest stays. */
function planOf(list: OldBranches, names: string[], where: keyof typeof PLACES): { plan: Plan; stays: string[] } {
  const plan = new Map<string, Plan[number]>();
  const stays = new Set<string>();
  for (const given of names) {
    const row = list.branches.find(({ name }) => name === given) ?? list.branches.find(({ name }) => visible(name) === given);
    if (!row) {
      const why = given === list.trunk || isSharedName(given) ? 'Puffin does not remove the default branch or a branch that people share.' : list.more ? `It is not among the ${list.branches.length} that Puffin lists at once.` : 'There is no branch with this name that can be removed.';
      stays.add(`${visible(given)}: ${why}`);
      continue;
    }
    const asked: readonly Where[] = PLACES[where].filter((one) => row[one]);
    if (!asked.length) stays.add(`${visible(row.name)}: It is not ${where === 'here' ? 'on this computer' : `on ${remoteOf(list)}`}.`);
    for (const one of asked) if (row[one]!.stays) stays.add(`${visible(row.name)} ${placeOf(list, one)}: ${row[one]!.stays}`);
    const goes = (one: Where) => (asked.includes(one) && !row[one]!.stays ? { commit: row[one]!.commit, isIn: row[one]!.isIn } : null);
    const [here, there] = [goes('here'), goes('there')];
    if (here || there) plan.set(row.name, { name: row.name, here, there });
  }
  return { plan: [...plan.values()], stays: [...stays] };
}

function questionAbout(list: OldBranches, repository: string, plan: Plan) {
  const rows = new Map(list.branches.map((row) => [row.name, row]));
  const onSide = (where: Where) => plan.flatMap(({ name, [where]: goes }) => (goes ? [{ name, commit: goes.commit, lacks: lacks(list, rows.get(name)![where]!) }] : []));
  const [here, there] = [onSide('here'), onSide('there')];
  const unmerged = new Set([...here, ...there].filter((one) => one.lacks).map(({ name }) => name)).size;
  const lines = (title: string, all: ReturnType<typeof onSide>) => (all.length ? [`${title}:\n${all.map((one) => `- ${one.name} at ${one.commit}${one.lacks ? `: ${one.lacks}` : ''}`).join('\n')}`] : []);
  return {
    title: plan.length === 1 ? 'Remove a branch' : `Remove ${plan.length} branches`,
    reason: [
      `The agent wants to remove ${plan.length === 1 ? 'a branch' : 'branches'} of yours.`,
      ...(unmerged ? [`${unmerged} of ${plan.length} ${unmerged === 1 ? 'has' : 'have'} commits that ${trunkOf(list)} does not have.`] : []),
      ...(there.length ? [`Others lose ${many(there.length, 'branch')} on ${remoteOf(list)}.`] : []),
    ].join(' '),
    detail: visible([
      `Repository: ${repository}`,
      ...lines('On this computer', here),
      ...lines(`On ${list.remote?.name} (${list.remote?.address})`, there),
      [
        ...(there.length ? [`Others who use ${list.remote!.name} no longer find ${there.length === 1 ? 'that branch' : 'those branches'} there.`] : []),
        `Puffin keeps the commits that ${trunkOf(list)} does not have in your repository, so such a branch can be made again.`,
      ].join('\n'),
    ].join('\n\n')),
  };
}

function outcomeOf(list: OldBranches, { branches }: Result<'removeBranches'>, stays: string[]): string {
  const removed: string[] = [];
  const left = [...stays];
  const kept: string[] = [];
  for (const outcome of branches) {
    const gone = (['here', 'there'] as const).filter((where) => outcome[where] === 'removed');
    if (gone.length) removed.push(`- ${visible(outcome.name)} ${gone.map((where) => placeOf(list, where)).join(' and ')}`);
    const still = (['here', 'there'] as const).filter((where) => outcome[where] === 'stays');
    if (still.length) left.push(`${visible(outcome.name)} ${still.map((where) => placeOf(list, where)).join(' and ')}: ${outcome.problem?.message ?? 'It was not removed.'}`);
    else if (outcome.problem) left.push(`${visible(outcome.name)}: ${outcome.problem.message}`);
    const isStillHere = outcome.here !== 'removed' && list.branches.find(({ name }) => name === outcome.name)?.here != null;
    kept.push(...backCommands(outcome.name, outcome.kept, isStillHere).map((command) => `- ${command}`));
  }
  return [
    removed.length ? `Removed:\n${removed.join('\n')}` : 'Nothing was removed.',
    ...(left.length ? [`Stays:\n${left.map((one) => `- ${one}`).join('\n')}`] : []),
    ...(kept.length ? [`Puffin kept the commits that ${trunkOf(list)} does not have. In the user’s own folder, not in your copy, these make branches again:\n${kept.join('\n')}`] : []),
  ].join('\n');
}

export function branchTools(repositories: TurnRepository[], calls: BranchCalls, signal: AbortSignal): AgentTool[] {
  const chosen = (given: string | null | undefined) => {
    const id = idOf(repositories, given) ?? repositories[0]!.id;
    return { id, name: repositories.find((one) => one.id === id)!.name };
  };
  const list = { ...ofRepository(repositories) };
  const remove = {
    branches: z.array(z.string().min(1)).min(1).max(MOST_OLD_BRANCHES).describe('Their names, exactly as list_branches gives them.'),
    where: z.enum(['here', 'remote', 'both']).describe('here: in the user’s own repository on this computer. remote: on the remote, where others lose them too. both: in the two.'),
    ...ofRepository(repositories),
  };
  return [
    {
      name: 'list_branches',
      description: 'Lists the branches of the user’s own repository, on this computer and on its remote: which of them the default branch has all of, their own commits, their pull requests, and why one cannot be removed. It changes nothing. Commands in your copy do not show these.',
      input: list,
      call: async (given) => {
        const { repository } = z.object(list).parse(given);
        const { id, name } = chosen(repository);
        return listOf(await calls.list(id), name);
      },
    },
    {
      name: 'remove_branches',
      description: 'Removes old branches of the user, only when the user asked to clean up. These are the branches in their own repository and on its remote, which commands in your copy do not reach: do not try it with git. Look with list_branches first. Puffin shows the user exactly what would go and asks, unless the chat works in Full access, and keeps the commits that the default branch does not have.',
      input: remove,
      call: async (given) => {
        const { branches, where, repository } = z.object(remove).parse(given);
        const { id, name } = chosen(repository);
        if (!calls.mayChange(id)) throw new ProblemError('invalid', `The user lets this chat only read ${name}, so no branch of it is removed.`);
        signal.throwIfAborted();
        const now = await calls.list(id);
        if (now.problem && !now.branches.length) throw new ProblemError(now.problem.code, now.problem.message, now.problem.fix);
        const { plan, stays } = planOf(now, branches, where);
        const staying = stays.map((one) => `- ${one}`).join('\n');
        if (!plan.length) return `Nothing was removed, and the user was not asked.\nStays:\n${staying}`;
        const isUnasked = calls.asksNothing();
        if (!isUnasked && !(await calls.ask(id, questionAbout(now, name, plan)))) return 'The user did not allow this. Do not try it another way.';
        signal.throwIfAborted();
        const done = await calls.remove({ repositoryId: id, address: now.remote?.address ?? null, branches: plan }, isUnasked ? 'itself' : 'yes');
        return outcomeOf(now, done, stays);
      },
    },
  ];
}
