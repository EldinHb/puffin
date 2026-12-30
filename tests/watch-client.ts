import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect } from 'vitest';
import type { TurnEvents, TurnInput } from '../src/engine/agents/agent.ts';
import { FakeAgent } from '../src/engine/agents/fake.ts';
import type { Problem, RoundItem, WatchItem } from '../src/protocol/index.ts';
import { gitWith } from '../src/plugins/git/engine.ts';
import { agentThat, eventually, isOn, naming, online, start, stop, type TestClient } from './engine-client.ts';
import type { GitHubStandIn, Pull, Repo } from './github.ts';
import { agentIds, AT, callTool, gitHubOnPath, github as before, opened } from './github-client.ts';
import { copiesOf, git, gitIn, home, project, write } from './worktree-client.ts';

// Watching a pull request, with the stand-in for GitHub, real git and an agent that does what a test says.

/** Fast enough for a test. */
export const paces = { look: 50, again: 50, pause: 1, watch: { tick: 20, short: 40, full: 200, quiet: 30 }, list: { on: 60, seen: 60, again: 60 } };
export const plugin = gitWith(paces);
/** As for a user: the look that misses nothing comes much later than a test waits. */
export const rare = (list: Partial<typeof paces.list> = {}) => gitWith({ ...paces, watch: { ...paces.watch, full: 600_000 }, list: { ...paces.list, ...list } });
/** The answers to this are made at once, and come as soon as `go` is called. */
export function held(name: string, isIt = () => true) {
  let go = () => {};
  const isThere = new Promise<void>((there) => {
    github.holds = (one) => {
      if (one !== name || !isIt()) return undefined;
      github.holds = () => undefined;
      there();
      return new Promise<void>((over) => (go = over));
    };
  });
  return { isThere, go: () => go() };
}

export let github: GitHubStandIn;
export let repo: Repo;
export let pull: Pull;
export let turns: TurnInput[];
type Works = (input: TurnInput, events: TurnEvents) => unknown;
let work: Works;
export const works = (next: Works) => (work = next);

export const answers = (input: TurnInput, ...given: { comment?: number; kind?: string; text?: string }[]) =>
  callTool(input, 'propose_answers', { answers: given.map(({ comment = 1, kind = 'done', text = 'I changed it.' }) => ({ comment, kind, text })) });
/** Does what the comment asks, and says so. */
export const fixes: Works = async (input) => {
  write('a.txt', 'better\n', input.repositories[0].folder);
  await answers(input, {});
};

/** What the agent itself says about signing in. */
export let saysNo: Problem | null = null;
export const says = (problem: Problem | null) => (saysNo = problem);
/** How often it was asked. */
export let asks = 0;

const agentOf = (id: 'fake' | 'codex') => ({ ...agentThat(async (input, events) => {
  turns.push(input);
  events.session('talk');
  await work(input, events);
  events.text('said', 'Done.');
}, async () => {
  asks++;
  return { ...(await new FakeAgent(0, id).describe()), problem: saysNo };
}), worksAlone: true });
const agent = agentOf('fake');
/** Both do what the test says. */
export const twoAgents = [agent, agentOf('codex')];
/** Two at the same time would both answer, and one would hide what the other misses. */
export const run = (made = plugin, agents: typeof agent | typeof twoAgents = agent) => {
  if (isOn) stop();
  return start(0, agents, undefined, (store, queue) => copiesOf(store, queue), [made]);
};

/** Not in the temporary folder, where Puffin does not push. */
let remotes: string;

beforeEach(async () => {
  stop();
  before.stop();
  const base = join(import.meta.dirname, '../.test-work');
  mkdirSync(base, { recursive: true });
  remotes = realpathSync.native(mkdtempSync(join(base, 'w-')));
  github = await gitHubOnPath();
  rmSync(join(home, 'garden-greenhouse.git'), { recursive: true });
  gitIn(home, 'config', '--global', '--remove-section', `url.${join(home, 'garden-greenhouse.git')}`);
  repo = github.add(home, AT, remotes);
  repo.writers = ['noor', 'kim', 'sam'];
  git('push', '-q', 'origin', 'main');
  git('switch', '-q', '-c', 'warm');
  write('warm.txt', 'warm\n');
  git('add', '.');
  git('commit', '-qm', 'Warm');
  git('push', '-q', 'origin', 'warm');
  git('switch', '-q', 'main');
  pull = { number: 7, title: 'Keep it warm', body: '', state: 'OPEN', head: 'warm', headOid: git('rev-parse', 'warm'), base: 'main', from: AT, draft: false, author: 'sam', reviews: [], threads: [], comments: [], verdicts: [] };
  repo.pulls.push(pull);
  turns = [];
  work = fixes;
  saysNo = null;
  await run();
});
afterEach(() => {
  github.stop();
  rmSync(remotes, { recursive: true, force: true, maxRetries: 5 }); // The engine can still write a last file.
});

let count = 100;
/** A new thread, as from a review. */
export function thread(body: string, author = 'noor', more: { editor?: string } = {}) {
  const made = { id: `T${++count}`, resolved: false, path: 'a.txt', line: 1, comments: [{ id: `r${count}`, author, body, ...more }] };
  pull.threads!.push(made);
  return made;
}
export const comment = (body: string, author = 'noor') => pull.comments!.push({ id: `c${++count}`, author, body });

export interface Watched {
  client: TestClient;
  chatId: string;
  repositoryId: string;
}
export async function watched(more: object = {}): Promise<Watched> {
  const { client, projectId, repositoryId } = await opened();
  const { chatId } = await client.call(plugin, 'watch', { repositoryId, number: 7, projectId, ...agentIds, mostRounds: 5, limit: null, signature: 'Written by an AI agent.', comments: [], asksFirst: false, ...more });
  await eventually(() => expect(client.state.chats.get(chatId)).toBeDefined());
  return { client, chatId, repositoryId };
}
export const again = async (chatId: string): Promise<TestClient> => {
  await run();
  const client = await online();
  await client.ask('loadChat', { chatId });
  return client;
};

export const rounds = (client: TestClient, chatId: string) => client.chat(chatId).items.filter((item): item is RoundItem => item.kind === 'round');
export const cards = (client: TestClient, chatId: string) => client.chat(chatId).items.filter((item): item is WatchItem => item.kind === 'watch');
export const ended = (client: TestClient, chatId: string, times = 1, timeout?: number) => eventually(() => expect(rounds(client, chatId).filter(({ state }) => state === 'done')).toHaveLength(times), timeout);
export async function asked(client: TestClient, chatId: string, why: WatchItem['why'], timeout?: number): Promise<WatchItem> {
  await eventually(() => expect(cards(client, chatId).filter(({ state }) => state === 'open').map((one) => one.why)).toContain(why), timeout);
  return cards(client, chatId).find((one) => one.why === why && one.state === 'open')!;
}
/** What a yes names, as the window shows it. */
export function namedIn(client: TestClient, { chatId, roundId }: WatchItem) {
  const round = rounds(client, chatId).find(({ id }) => id === roundId);
  return round && { commit: round.commit, answers: round.answers.map(({ commentId, text }) => ({ commentId, text })) };
}
export const answerCard = (client: TestClient, item: WatchItem, more: { goOn?: boolean; text?: string | null; also?: string[]; open?: string[]; answers?: { commentId: string; text: string | null }[] } = {}) => client.call(plugin, 'answerWatch', { ...naming(item), goOn: true, text: null, also: [], ...namedIn(client, item), ...more });

/** The branch of the pull request on the remote. */
export const tip = () => gitIn(repo.git, 'rev-parse', 'warm');
export const commits = () => Number(gitIn(repo.git, 'rev-list', '--count', 'main..warm'));
/** What Puffin wrote there. */
export const written = () => [...pull.threads!.flatMap(({ comments }) => comments), ...pull.comments!].filter(({ body }) => body.includes('<!-- puffin:')).map(({ body }) => body.replace(/\s*<!--.*-->/, ''));
/** Somebody else pushes to the branch. */
export function pushByOther(name = 'other.txt') {
  const folder = join(home, `other-${++count}`);
  gitIn(home, 'clone', '-q', '-b', 'warm', repo.git, folder);
  writeFileSync(join(folder, name), 'x\n');
  gitIn(folder, 'add', '.');
  gitIn(folder, 'commit', '-qm', 'Other');
  gitIn(folder, 'push', '-q', 'origin', 'warm');
}
export { project };
