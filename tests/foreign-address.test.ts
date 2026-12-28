import { beforeEach, expect, test } from 'vitest';
import type { Source } from '../src/protocol/index.ts';
import { agentIds, AT, github, inputs, opened, plugin, refusal, repo } from './github-client.ts';
import { settled } from './worktree-client.ts';

// An address can come from anywhere, and `gh` contacts the computer that is in it. So nobody is asked before the
// repository is known to be one of the user's.

const FOREIGN = [
  'https://evil.example/garden/greenhouse/issues/1',
  'https://github.com.evil.example/garden/greenhouse/issues/1',
  'https://github.com@evil.example/garden/greenhouse/issues/1',
  'https://evil.example@github.com/garden/greenhouse/issues/1',
  'https://github.com:8443/garden/greenhouse/issues/1',
  'https://g\u0456thub.com/garden/greenhouse/issues/1',
  'https://github.com/elsewhere/greenhouse/issues/1',
  'https://github.com/garden/greenhouse2/pull/1',
];

beforeEach(() => void repo.issues.push({ number: 1, title: 'Too cold', body: '', author: 'noor', comments: [] }));

/** How often `gh` was started for this. */
async function startsOf(go: () => Promise<unknown>): Promise<number> {
  const before = github.starts;
  await go();
  return github.starts - before;
}

test('nobody is asked about an address of elsewhere, however much it looks like the own one', async () => {
  const { client, projectId, repositoryId } = await opened();
  const { chatId } = await client.ask('startChat', { projectId, ...agentIds, text: 'Hello' });
  await settled(client, chatId, 1);
  const no = expect.stringMatching(/is not a repository of your projects, so Puffin did not look there\.$/) as string;
  const ways = (link: string, source: Source, ours: Source): [string, () => Promise<unknown>, unknown][] => [
    ['read', () => client.call(plugin, 'read', { repositoryId: null, link }), no],
    ['read, beside a repository', () => client.call(plugin, 'read', { repositoryId, link }), no],
    ['find', async () => expect(await client.call(plugin, 'find', { repositoryIds: [repositoryId], text: link })).toEqual({ found: [], problem: null }), 'It was done.'],
    ['reply', () => client.call(plugin, 'reply', { url: link, threadId: 'T1', sendId: 'window-0001', text: 'Hello' }), no],
    ['solve', () => client.call(plugin, 'solve', { url: link, threadId: 'T1', isSolved: true }), no],
    // Also not about the one that is fine.
    ['startChat', () => client.ask('startChat', { projectId, ...agentIds, text: 'Solve it', sources: [ours, source] }), no],
    ['sendMessage', () => client.ask('sendMessage', { chatId, text: 'And this', sources: [ours, source] }), no],
  ];
  for (const link of FOREIGN) {
    const source: Source = { kind: 'issue', url: link, repository: AT, number: 1, title: 'Too cold' };
    for (const [name, go, says] of ways(link, source, { ...source, url: `https://github.com/${AT}/issues/1` })) {
      expect(await startsOf(async () => expect(await refusal(go()), `${name}: ${link}`).toEqual(says)), `${name}: ${link}`).toBe(0);
    }
  }
  expect(inputs).toHaveLength(1);
});

test('what is the user\'s own is read, and only in the project when that is asked', async () => {
  const { client, repositoryId } = await opened();
  const read = (link: string, among?: string[]) => client.call(plugin, 'read', { repositoryId: null, link, ...(among && { among }) });
  for (const link of [`https://github.com/${AT}/issues/1`, `https://www.GitHub.com/${AT}/issues/1#x`, `${AT}#1`]) expect(await read(link, [repositoryId]), link).toMatchObject({ repositoryId, repositoryIds: [repositoryId] });
  expect(await startsOf(async () => expect(await refusal(read(`https://github.com/${AT}/issues/1`, ['another']))).toContain('is not a repository of this project'))).toBe(0);
});
