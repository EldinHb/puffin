import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from 'vitest';
import type { TopicValue } from '../src/plugin-api/index.ts';
import type { AnyPull, git, PullSettings } from '../src/plugins/git/contract.ts';
import { eventually, type TestClient } from './engine-client.ts';
import { agentIds, AT, callTool, last, opened } from './github-client.ts';
import type { Pull } from './github.ts';
import { plugin, repo, works } from './watch-client.ts';
import { gitIn, home, write } from './worktree-client.ts';

// Pull requests of others that are safe by the rules, for the trial and for approving by itself.

type Trial = TopicValue<typeof git, 'trial'>;
const other = () => join(home, 'theirs');
/** Of noor, whom the user approved before, with only documentation and a check that passed. */
export function theirs(number: number, more: Partial<Pull> = {}, path = `docs/setup/${number}.md`): Pull {
  if (!existsSync(other())) gitIn(home, 'clone', '-q', repo.git, other());
  gitIn(other(), 'switch', '-qC', `work-${number}`, 'origin/main');
  const made: Pull = { number, title: `Work ${number}`, body: '', state: 'OPEN', head: `work-${number}`, headOid: '', base: 'main', from: AT, draft: false, author: 'noor', asked: ['sam'], checks: 'SUCCESS', reviews: [], ...more };
  commits(made, 'one\n', path);
  repo.pulls.push(made);
  return made;
}
export function commits(to: Pull, text: string, path = `docs/setup/${to.number}.md`) {
  gitIn(other(), 'switch', '-q', to.head);
  write(path, text, other());
  gitIn(other(), 'add', '.');
  gitIn(other(), 'commit', '-qm', 'Work');
  gitIn(other(), 'push', '-q', 'origin', `${to.head}:refs/pull/${to.number}/head`);
  to.headOid = gitIn(other(), 'rev-parse', 'HEAD');
}
export const review = (to: Pull, event: string, author = 'sam') => to.reviews.push({ url: `r${to.reviews.length}`, body: '', author, event, commit: to.headOid, comments: [] });
export const reads = (isFine = true) => works((input) => callTool(input, 'propose_review', { text: 'I read it.', comments: [], isFine }));

export interface On {
  client: TestClient;
  repositoryId: string;
  trial: () => Trial;
  one: (number: number) => Trial['pulls'][number] | undefined;
  row: (number: number) => AnyPull | undefined;
}
export async function follow(client: TestClient, repositoryId: string): Promise<On> {
  const [values, all] = [await client.watch(plugin, 'trial', { repositoryId }), await client.watch(plugin, 'allPulls', {})];
  const trial = () => last(values)!;
  return { client, repositoryId, trial, one: (number) => trial().pulls.find(({ source }) => source.number === number), row: (number) => last(all)?.pulls.find(({ source }) => source.number === number) };
}
/** Long ago, and merged, so that noor is somebody whom the user knows. */
export const old = () =>
  repo.pulls.push({ number: 1, title: 'Old', body: '', state: 'MERGED', head: 'old', headOid: 'a'.repeat(40), base: 'main', from: AT, draft: false, author: 'noor', at: new Date(Date.now() - 30 * 24 * 60 * 60_000).toISOString(), reviews: [{ url: 'x', body: '', author: 'sam', event: 'APPROVE', commit: 'a'.repeat(40), comments: [] }] });
export async function turnedOn(more: Partial<PullSettings> = {}): Promise<On> {
  old();
  const { client, repositoryId } = await opened();
  await client.call(plugin, 'setPullsForAll', { leavesPart: false, reviewer: agentIds });
  await client.call(plugin, 'setPulls', { repositoryId, isOn: true, own: 'nothing', ...more });
  return follow(client, repositoryId);
}
export const is = (on: On, number: number, what: string) => eventually(() => expect(on.one(number)?.stops[0]?.rule ?? on.one(number)?.is).toBe(what));
