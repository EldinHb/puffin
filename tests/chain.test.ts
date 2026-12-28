import { expect, test } from 'vitest';
import { eventually, naming } from './engine-client.ts';
import { agentIds, callTool, opened, pullItems, textsOf } from './github-client.ts';
import { cards, ended, fixes, github, plugin, repo, rounds, turns, works } from './watch-client.ts';
import { git, gitIn, read, settled, write } from './worktree-client.ts';

// All of it after each other, as a user does it: an issue, a chat, Accept on a new branch, a pull request, a review, and watching.

test('from an issue to an answered review, without a change in the branch and files of the user', async () => {
  repo.issues.push({ number: 1, title: 'Too cold', body: 'Heat it.', author: 'noor', comments: [] });
  write('mine.txt', 'not finished\n');
  const before = [git('rev-parse', 'HEAD'), git('symbolic-ref', 'HEAD'), git('status', '--porcelain'), read('a.txt')];
  const { client, projectId, repositoryId } = await opened();

  const { source } = await client.call(plugin, 'read', { repositoryId, link: '1' });
  works((input) => write('heat.txt', 'warm\n', input.repositories[0].folder));
  const { chatId } = await client.ask('startChat', { projectId, ...agentIds, text: 'Solve it', source });
  await settled(client, chatId, 1);
  expect(turns[0]!.prompt).toContain('Heat it.');

  const result = client.chat(chatId).items.find(({ kind }) => kind === 'result')!;
  await client.ask('acceptResult', { ...naming(result), newBranch: 'fix-cold' });
  const accepted = git('rev-parse', 'fix-cold');
  expect(client.chat(chatId).items.find(({ id }) => id === result.id)).toMatchObject({ state: 'accepted', repositories: [{ accepted: { branch: 'fix-cold', isNewBranch: true, commit: accepted } }] });

  works((input) => callTool(input, 'propose_pull_request', { title: 'Heat the plants', text: 'It was cold.' }));
  await client.call(plugin, 'draftPulls', naming(result));
  await eventually(() => expect(pullItems(client, chatId)).toHaveLength(1));
  const [item] = pullItems(client, chatId);
  expect(github.calls.filter((name) => /^P(OST|ATCH)/.test(name))).toEqual([]);
  await client.call(plugin, 'openPulls', { ...naming(item!), drafts: textsOf(item!) });
  const pull = repo.pulls.at(-1)!;
  expect(pull).toMatchObject({ title: 'Heat the plants', head: 'fix-cold', base: 'main', headOid: accepted });

  works(fixes);
  const { chatId: watching } = await client.call(plugin, 'watch', { repositoryId, number: pull.number, projectId, ...agentIds, mostRounds: 5, limit: null, signature: 'Written by an AI agent.', comments: [], asksFirst: false });
  const thread = { id: 'T1', resolved: false, path: 'heat.txt', line: 1, comments: [{ id: 'r1', author: 'noor', body: 'And make it better.' }] };
  pull.threads = [thread];
  await ended(client, watching);
  expect(rounds(client, watching)).toHaveLength(1);
  expect(gitIn(repo.git, 'rev-list', '--reverse', 'main..fix-cold').split('\n')).toEqual([accepted, gitIn(repo.git, 'rev-parse', 'fix-cold')]);
  expect(gitIn(repo.git, 'show', 'fix-cold:a.txt')).toBe('better');
  expect(thread).toMatchObject({ resolved: true, comments: [{ author: 'noor' }, { body: expect.stringMatching(/^I changed it\.\n\nWritten by an AI agent\./) as string }] });
  expect(thread.comments).toHaveLength(2);

  // The user sees all of it on GitHub only: their own branch, files and what they were doing are as they were.
  expect([git('rev-parse', 'HEAD'), git('symbolic-ref', 'HEAD'), git('status', '--porcelain'), read('a.txt')]).toEqual(before);
  expect(git('rev-parse', 'fix-cold')).toBe(accepted);
  pull.state = 'MERGED';
  const states = await client.watch(plugin, 'watches', {});
  await eventually(() => expect(states.at(-1)!.watches.filter(({ state }) => state !== 'ended')).toEqual([]));
  expect(cards(client, watching)).toEqual([]);
});
