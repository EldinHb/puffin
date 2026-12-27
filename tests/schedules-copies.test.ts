import { renameSync } from 'node:fs';
import { expect, test } from 'vitest';
import { manifest, schedules as contract } from '../src/plugins/schedules/contract.ts';
import { schedulesPlugin } from '../src/plugins/schedules/engine.ts';
import { eventually, firstOf, online, openTrusted, stop } from './engine-client.ts';
import { git, inputs, project, read, startReal, write } from './worktree-client.ts';

// A scheduled run works while nobody looks, so it never works in the folder of the user itself. With real git.

const part = { manifest, contract };

test('it only runs in a copy: without git or a commit it is refused, and one that loses it later waits, and touches nothing', async () => {
  const clock = { ahead: 0, now: () => Date.now() + clock.ahead, zone: () => 'UTC', every: (look: () => Promise<void>) => {
    const timer = setInterval(() => void look(), 20);
    return () => clearInterval(timer);
  } };
  clock.ahead = (65 - new Date().getUTCMinutes()) * 60_000;
  const later = async () => {
    clock.ahead += 60 * 60_000;
    await new Promise((resolve) => setTimeout(resolve, 100));
    clock.ahead += 31_000;
  };
  stop();
  await startReal([schedulesPlugin(clock)]);
  const client = await online();
  await eventually(() => expect(client.state.agents).toHaveLength(1));
  const projectId = await openTrusted(client, project);
  const written = { name: 'Packages', text: 'rm -f a.txt; echo changed > b.txt', projectId, agentId: 'fake', modelId: 'fake-large', effortId: null, modeId: 'edits', limit: null, when: { kind: 'hours' as const, every: 1, between: null, days: [1, 2, 3, 4, 5, 6, 7] } };
  const { scheduleId } = await client.call(part, 'save', written);
  await client.call(part, 'turn', { scheduleId, isOn: true });
  const values = await client.watch(part, 'list', {});
  const shown = () => values.at(-1)!.schedules[0]!;
  const inInbox = () => client.state.plugins.find(({ id }) => id === part.manifest.id)!.waits ?? [];
  const save = () => client.call(part, 'save', written).then(() => 'It worked.', (error: Error) => error.message);

  renameSync(`${project}/.git`, `${project}/../git-away`);
  const NO_GIT = 'A schedule needs a copy to work in, and garden is not in a git repository.';
  expect(await save()).toBe(NO_GIT);
  await later();
  await eventually(() => expect(shown().due?.waits).toMatchObject({ kind: 'problem', problem: { code: 'no-git', message: NO_GIT, fix: 'Make it a git repository with a first commit.' } }));

  git('init', '-q');
  expect(await save()).toBe('A schedule needs a copy to work in, and garden has no commit yet.');
  await eventually(() => expect(shown().due?.waits).toMatchObject({ problem: { code: 'no-commits', fix: 'Make a first commit.' } }));
  expect(inInbox()).toMatchObject([{ title: 'Cannot start', problem: { code: 'no-commits' }, note: expect.stringMatching(/^Meant for /) as unknown }]);
  expect([inputs, client.state.chats.size, read('b.txt')]).toEqual([[], 0, 'b\n']);

  git('add', '.');
  git('commit', '-qm', 'first');
  await eventually(() => expect(client.state.chats.size).toBe(1));
  await eventually(() => expect(inInbox()).toEqual([]));
  const [chat] = [...client.state.chats.values()];
  await eventually(() => expect(chat && client.state.chats.get(chat.chat.id)!.chat.worksInFolder).toBe(false));
  await eventually(() => expect(inputs).toHaveLength(1));
  await eventually(() => expect(client.chat(chat!.chat.id).turns.at(-1)!.state).toBe('done'));
  expect([read('a.txt').slice(0, 3), read('b.txt')]).toEqual(['one', 'b\n']);
  expect(firstOf(client, projectId).noWorktrees).toBeNull();
  write('c.txt', 'x');
});
