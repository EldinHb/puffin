import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { describePush, planPush, push, type PushPlan, type PushRequest } from '../src/engine/push.ts';

// Only to bare repositories beside the project. Not in the system's temporary folder: that is refused.

let base: string;
let project: string;
let remote: string;
const run = (folder: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: folder, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const git = (...args: string[]) => run(project, ...args);
const refs = (folder = remote) => run(folder, 'for-each-ref', '--format=%(refname) %(objectname)').split('\n').filter(Boolean);
const commit = (message: string) => {
  git('commit', '-q', '--allow-empty', '-m', message);
  return git('rev-parse', 'HEAD');
};
const plain: PushRequest = { branch: null, remote: null, force: false };
const go = (plan: PushPlan, request = plain) => push(plan, request, new AbortController().signal);
const plan = async (request = plain) => (await planPush(project, request))!;

beforeEach(() => {
  const place = join(import.meta.dirname, '../test-results');
  mkdirSync(place, { recursive: true });
  base = realpathSync.native(mkdtempSync(join(place, 'push-')));
  project = join(base, 'project');
  remote = join(base, 'remote.git');
  execFileSync('git', ['init', '-q', '-b', 'main', project]);
  execFileSync('git', ['init', '-q', '--bare', remote]);
  git('remote', 'add', 'origin', remote);
  commit('first');
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

test('it shows the real address, branch and commits, and pushes only that branch', async () => {
  git('tag', 'v1');
  git('branch', 'other');
  git('update-ref', 'refs/puffin/checkpoints/x', 'HEAD');
  git('config', 'push.followTags', 'true');
  git('config', 'remote.origin.mirror', 'true');
  const second = commit('second');
  const first = await plan();
  expect(first).toMatchObject({ address: remote, branch: 'main', commit: second, base: null, adds: { count: 2 }, removes: { count: 0 } });
  const { title, detail } = describePush(first);
  expect(title).toBe('Push to a remote');
  for (const part of [remote, 'main', second, 'first', 'second']) expect(detail).toContain(part);
  await go(first);
  expect(refs()).toEqual([`refs/heads/main ${second}`]);
  expect(await planPush(project, plain)).toBeNull();

  const third = commit('third');
  expect(await plan()).toMatchObject({ base: second, adds: { count: 1, titles: [expect.stringContaining('third') as string] } });
  await go(await plan());
  expect(refs()).toEqual([`refs/heads/main ${third}`]);
});

test('what changed after it was shown is not pushed', async () => {
  const shown = await plan();
  const elsewhere = join(base, 'elsewhere.git');
  execFileSync('git', ['init', '-q', '--bare', elsewhere]);
  git('remote', 'set-url', '--push', 'origin', elsewhere);
  await expect(go(shown)).rejects.toThrow('Nothing was pushed');
  expect((await plan()).address).toBe(elsewhere);
  git('config', '--unset', 'remote.origin.pushurl');
  git('config', `url.${elsewhere}.pushInsteadOf`, remote);
  expect((await plan()).address).toBe(elsewhere);
  await expect(go(shown)).rejects.toThrow('Nothing was pushed');
  git('config', '--unset', `url.${elsewhere}.pushInsteadOf`);
  commit('more');
  await expect(go(shown)).rejects.toThrow('Nothing was pushed');
  expect([...refs(), ...refs(elsewhere)]).toEqual([]);
});

test('commits of others are only overwritten after a question that says so', async () => {
  await go(await plan());
  const lost = commit('theirs');
  await go(await plan());
  git('reset', '-q', '--hard', 'HEAD~1');
  const mine = commit('mine');
  await expect(planPush(project, plain)).rejects.toThrow('has commits that yours does not have');
  const force = { ...plain, force: true };
  const shown = await plan(force);
  expect(describePush(shown)).toMatchObject({ title: 'Overwrite a branch on the remote', detail: expect.stringMatching(/LOSES \(1\):\n.*theirs/) as string });
  expect(refs()).toEqual([`refs/heads/main ${lost}`]);

  // Someone else pushed meanwhile, which this computer does not know.
  const unseen = run(remote, 'commit-tree', `${lost}^{tree}`, '-p', lost, '-m', 'unseen');
  run(remote, 'update-ref', 'refs/heads/main', unseen);
  await expect(go(shown, force)).rejects.toThrow('other commits than this computer knows');
  run(remote, 'update-ref', 'refs/heads/main', lost);
  await go(shown, force);
  expect(refs()).toEqual([`refs/heads/main ${mine}`]);
});

test('no hook or program of the project runs', async () => {
  const trap = join(project, 'trap.sh');
  const sprung = join(base, 'sprung');
  writeFileSync(trap, `#!/bin/sh\necho "$0" >> '${sprung}'\n`);
  chmodSync(trap, 0o755);
  for (const hook of ['pre-push', 'reference-transaction']) execFileSync('cp', [trap, join(project, '.git/hooks', hook)]);
  git('config', 'remote.origin.receivepack', trap);
  git('config', 'core.sshCommand', trap);
  git('config', 'credential.helper', trap);
  rmSync(sprung, { force: true });
  await go(await plan());
  expect(refs()).toHaveLength(1);
  expect(existsSync(sprung)).toBe(false);
});

test('strange addresses and names are refused, and a password is not shown', async () => {
  const inside = join(project, 'inside.git');
  execFileSync('git', ['init', '-q', '--bare', inside]);
  for (const address of [`ext::sh -c x`, inside, join(tmpdir(), 'x.git'), 'http://example.invalid/x.git', 'git://example.invalid/x']) {
    git('remote', 'set-url', 'origin', address);
    await expect(planPush(project, plain), address).rejects.toMatchObject({ problem: { code: 'invalid' } });
  }
  git('remote', 'set-url', 'origin', 'https://me:hunter2@example.invalid/x.git');
  expect(describePush(await plan()).detail).toContain('To: https://•••@example.invalid/x.git');
  expect(describePush(await plan()).detail).not.toContain('hunter2');
  git('remote', 'set-url', 'origin', 'git@example.invalid:me/x.git');
  expect((await plan()).address).toBe('git@example.invalid:me/x.git');
  for (const branch of ['--mirror', 'refs/puffin/checkpoints/x', '+main', 'main:other', 'nope']) {
    await expect(planPush(project, { ...plain, branch }), branch).rejects.toThrow('There is no branch');
  }
  git('remote', 'set-url', '--add', '--push', 'origin', remote);
  git('remote', 'set-url', '--add', '--push', 'origin', join(base, 'b.git'));
  await expect(planPush(project, plain)).rejects.toThrow('several addresses');
});
