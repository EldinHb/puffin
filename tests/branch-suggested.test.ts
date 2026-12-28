import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { naming } from './engine-client.ts';
import { accept, begin, changesNothing, git, home, inputs, result, type Begun } from './worktree-client.ts';

// The name that is filled in for a new branch, with real git.

const suggested = async (begun: Begun) => (await changesNothing(() => begun.client.ask('suggestBranch', naming(result(begun))))).name;

test('the agent hears how branches are called, and its name is used, also for later work', async () => {
  git('branch', 'fix/11-beds');
  const begun = await begin('@branch fix/12-frost: Warn about frost');
  expect(inputs[0]!.about).toContain('The newest branches are called: fix/11-beds.');
  expect(result(begun)).toMatchObject({ branch: 'fix/12-frost', repositories: [{ message: 'Warn about frost' }] });
  expect(await suggested(begun)).toBe('fix/12-frost');
  // A turn that says nothing about it keeps the name, because that work is still in it.
  await begun.say('echo a > other.txt');
  expect(await suggested(begun)).toBe('fix/12-frost');
  await begun.say('@branch fix/12-frost-and-heat: Warn about frost and heat');
  expect(await suggested(begun)).toBe('fix/12-frost-and-heat');
  expect(await accept(begun, { newBranch: await suggested(begun) })).toMatchObject({ ok: true });
  expect(git('show', 'fix/12-frost-and-heat:other.txt')).toBe('a');
  // What comes after that is other work, without a name of the agent.
  await begun.say('echo new > new.txt');
  expect(result(begun).branch).toBeUndefined();
  expect(await suggested(begun)).toBe('echo-new-new-txt');
});

test('a name that is taken here or at the remote gets a number, and Accept takes it', async () => {
  const remote = join(home, 'remote.git');
  execFileSync('git', ['init', '-q', '--bare', remote]);
  git('remote', 'add', 'origin', remote);
  git('push', '-q', 'origin', 'main:fix/frost', 'main:trunk');
  git('fetch', '-q');
  git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk');
  const begun = await begin('@branch fix/frost: Warn about frost');
  expect(git('branch', '--list', 'fix/*')).toBe('');
  expect(await suggested(begun)).toBe('fix/frost-2');
  git('branch', 'fix/frost-2'); // Made after the agent proposed it.
  expect(await suggested(begun)).toBe('fix/frost-3');
  expect(await accept(begun, { newBranch: 'fix/frost-3' })).toMatchObject({ ok: true });
});

test.each(['trunk', 'main', 'not a name', '--force', 'a..b', 'x'.repeat(61), 'fix/\u202efrost'])('“%s” of an agent falls back to the commit message', async (name) => {
  git('update-ref', 'refs/remotes/origin/trunk', 'main');
  git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk');
  const begun = await begin(`@branch ${name}: Warn about frost\n\nIt came too late.`);
  expect(await suggested(begun)).toBe('warn-about-frost');
});
