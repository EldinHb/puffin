import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, expect, onTestFinished, vi } from 'vitest';
import type { AgentAdapter, TurnInput } from '../src/engine/agents/agent.ts';
import { gitWith } from '../src/plugins/git/engine.ts';
import type { PullRequestItem, Source } from '../src/protocol/index.ts';
import { agentThat, eventually, firstOf, naming, online, openTrusted, start, stop, type TestClient } from './engine-client.ts';
import { GitHubStandIn, type Repo } from './github.ts';
import { copiesOf, git, gitIn, home, project, settled, write } from './worktree-client.ts';

// GitHub as Puffin uses it, with a stand-in for `gh` and for GitHub behind it, and with real git.

export const AT = 'garden/greenhouse';
export const plugin = gitWith({ look: 50, again: 50, pause: 1, list: { on: 50, seen: 50, again: 50 } });
export const agentIds = { agentId: 'fake', modelId: 'fake-large', effortId: 'high' };
export let github: GitHubStandIn;
export let repo: Repo;
/** What the agent does in a turn. */
export let work: (input: TurnInput) => unknown;
export const works = (next: typeof work) => (work = next);
export let inputs: TurnInput[];
/** What a turn costs, in dollars. */
export const costs = { dollars: 0 };
export const agent: AgentAdapter = agentThat(async (input, events) => {
  inputs.push(input);
  events.session('talk');
  if (costs.dollars) events.usage({ inputTokens: 1, cachedTokens: 0, outputTokens: 1, dollars: costs.dollars });
  await work(input);
  events.text('said', 'Done.');
});
export const callTool = async (input: TurnInput, name: string, params: object) => input.tools!.find((one) => one.name === name)!.call(params as never);


export const run = () => start(0, agent, undefined, (store, queue) => copiesOf(store, queue), [plugin]);
export async function connected() {
  const client = await online();
  await eventually(() => expect(client.state.agents).not.toHaveLength(0));
  return client;
}

export async function gitHubOnPath(): Promise<GitHubStandIn> {
  const bin = join(home, 'stand-ins');
  vi.stubEnv('PATH', [bin, process.env.PATH].join(delimiter));
  return GitHubStandIn.start(bin);
}

beforeEach(async () => {
  github = await gitHubOnPath();
  repo = github.add(home, AT);
  git('remote', 'add', 'origin', `git@github.com:${AT}.git`);
  git('push', '-q', 'origin', 'main');
  inputs = [];
  costs.dollars = 0;
  work = () => {};
  stop();
  await run();
});
afterEach(() => github.stop());

/** The remote is not in the temporary folder, where Puffin asks none. */
export function asksRemote() {
  const base = join(import.meta.dirname, '../.test-work');
  mkdirSync(base, { recursive: true });
  const place = realpathSync.native(mkdtempSync(join(base, 'g-')));
  onTestFinished(() => rmSync(place, { recursive: true, force: true }));
  gitIn(home, 'config', '--global', '--remove-section', `url.${repo.git}`);
  Object.assign(repo, github.add(home, AT, place));
  github.repos.set(AT, repo);
  git('push', '-q', 'origin', 'main');
}

export async function opened(at = project) {
  const client = await connected();
  const projectId = await openTrusted(client, at);
  const repositoryId = firstOf(client, projectId).id;
  return { client, projectId, repositoryId };
}
export const last = <T>(values: T[]) => values.at(-1);
export const refusal = async (asked: Promise<unknown>) => ((await asked.then(() => 'It was done.', (error: Error) => error.message)));

/** A chat of which the work is accepted into the branch "warm", in these folders. */
export async function accepted(folders = [project], more: { sources?: Source[] } = {}) {
  const { client, projectId, repositoryId } = await opened();
  const repositories = [{ repositoryId, access: 'change' as const }];
  for (const folder of folders.slice(1)) {
    const id = firstOf(client, await openTrusted(client, folder)).id;
    repositories.push({ repositoryId: id, access: 'change' });
  }
  work = (input) => input.repositories.forEach(({ folder }) => writeFileSync(join(folder, 'warm.txt'), 'warm\n'));
  const { chatId } = await client.ask('startChat', { projectId, ...agentIds, repositories, text: 'Make it warm', ...more });
  await settled(client, chatId, 1);
  const result = client.chat(chatId).items.find(({ kind }) => kind === 'result')!;
  await client.ask('acceptResult', { ...naming(result), newBranch: 'warm' });
  return { client, chatId, result, commit: gitIn(folders[0]!, 'rev-parse', 'warm') };
}

export const pullItems = (client: TestClient, chatId: string) => client.chat(chatId).items.filter((item): item is PullRequestItem => item.kind === 'pull-request');
export async function drafted(folders = [project]) {
  const made = await accepted(folders);
  await made.client.call(plugin, 'draftPulls', naming(made.result));
  await eventually(() => expect(pullItems(made.client, made.chatId)).toHaveLength(1));
  return { ...made, item: pullItems(made.client, made.chatId)[0]! };
}
export const textsOf = ({ drafts }: PullRequestItem) => drafts.map(({ repositoryId, title, text }) => ({ repositoryId, title, text, isDraft: false }));
export const open = (client: TestClient, item: PullRequestItem) => client.call(plugin, 'openPulls', { ...naming(item), drafts: textsOf(item) });

export function second() {
  const folder = join(home, 'shed');
  const shed = github.add(home, 'garden/shed');
  gitIn(home, 'init', '-q', folder);
  write('c.txt', 'c\n', folder);
  gitIn(folder, 'add', '.');
  gitIn(folder, 'commit', '-qm', 'start');
  gitIn(folder, 'remote', 'add', 'origin', 'git@github.com:garden/shed.git');
  gitIn(folder, 'push', '-q', 'origin', 'main');
  return { folder, shed };
}
