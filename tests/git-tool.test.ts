import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { branchesOf, planGitChange, settleBranches, worktreesIn, type GitRequest } from '../src/engine/git-tool.ts';

let base: string;
let folder: string;
const run = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const git = (...args: string[]) => run(folder, ...args);
const upstream = (branch: string) => git('for-each-ref', '--format=%(upstream:short)', `refs/heads/${branch}`);
const plan = (action: GitRequest['action'], more: Partial<GitRequest> = {}) => planGitChange(folder, folder, { action, name: null, branch: null, value: null, ...more });

beforeEach(() => {
  base = mkdtempSync(join(realpathSync.native(tmpdir()), 'puffin-tool-'));
  folder = join(base, 'project');
  const remote = join(base, 'remote.git');
  execFileSync('git', ['init', '-q', '--bare', remote]);
  execFileSync('git', ['init', '-q', '-b', 'main', folder]);
  writeFileSync(join(folder, 'a.txt'), 'a\n');
  git('add', '.');
  git('commit', '-qm', 'start');
  git('remote', 'add', 'origin', remote);
  git('push', '-q', 'origin', 'main', 'main:topic', 'main:feature/one');
  git('fetch', '-q');
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

test('a branch made from a remote one follows it, as git does by itself', async () => {
  const known = await branchesOf(folder);
  const agent = (...args: string[]) => git('-c', 'branch.autoSetupMerge=false', ...args);
  agent('switch', '-q', 'topic');
  expect(upstream('topic')).toBe('');
  expect(await settleBranches(folder, known, 'git switch topic')).toEqual(['The branch topic follows origin/topic.']);
  expect(upstream('topic')).toBe('origin/topic');
  agent('switch', '-qc', 'mine', 'origin/feature/one');
  agent('branch', 'local', 'main');
  expect(await settleBranches(folder, known, '')).toEqual(['The branch mine follows origin/feature/one.']);
  expect([upstream('mine'), upstream('local')]).toEqual(['origin/feature/one', '']);
  agent('branch', '--no-track', 'loose', 'origin/topic');
  expect(await settleBranches(folder, known, 'git branch --no-track loose origin/topic')).toEqual([]);
  git('update-ref', '-d', 'refs/heads/mine');
  await settleBranches(folder, known, '');
  expect(readFileSync(join(folder, '.git/config'), 'utf8')).not.toContain('"mine"');
});

test('it lets a branch follow and renames one without a question', async () => {
  git('branch', 'work');
  const follow = await plan('follow', { branch: 'work', value: 'origin/feature/one' });
  expect(follow.question).toBeNull();
  await follow.run();
  expect(upstream('work')).toBe('origin/feature/one');
  await (await plan('rename-branch', { branch: 'work', name: 'play' })).run();
  expect(upstream('play')).toBe('origin/feature/one');
  await expect(plan('rename-branch', { branch: 'play', name: 'main' })).rejects.toThrow('already is');
  await expect(plan('follow', { branch: 'play', value: 'origin/nope' })).rejects.toThrow('no remote branch');
  await expect(plan('follow', { branch: 'play', value: '/elsewhere' })).rejects.toThrow('no remote branch');
});

test('remotes and settings are asked, and nothing that starts a program can be set', async () => {
  const add = await plan('add-remote', { name: 'up', value: 'https://me:hunter2@example.invalid/x.git' });
  expect(add.question!.detail).toBe('Name: up\nAddress: https://•••@example.invalid/x.git');
  expect(git('remote')).toBe('origin');
  await add.run();
  expect(git('remote', 'get-url', 'up')).toContain('example.invalid');
  expect((await plan('change-remote', { name: 'up', value: '/y' })).question!.detail).toContain('New address: /y');
  await (await plan('remove-remote', { name: 'up' })).run();
  expect(git('remote')).toBe('origin');
  await (await plan('set', { name: 'user.name', value: 'Someone' })).run();
  expect(readFileSync(join(folder, '.git/config'), 'utf8')).toContain('Someone');
  for (const name of ['core.hooksPath', 'core.sshCommand', 'alias.x', 'filter.x.clean', 'include.path', 'core.fsmonitor', 'credential.helper']) {
    await expect(plan('set', { name, value: 'x' }), name).rejects.toThrow('does not change');
  }
  await expect(plan('set', { name: 'user.name', value: 'x\n[core]\nfsmonitor = y' })).rejects.toThrow();
  await expect(plan('add-remote', { name: 'x', value: 'ext::sh -c y' })).rejects.toThrow('this kind of address');
  await expect(plan('add-remote', { name: '--mirror=push', value: '/x' })).rejects.toThrow();
});

test('a worktree goes inside the project, and is not taken for a part of it', async () => {
  const add = await plan('add-worktree', { branch: 'feature/one' });
  expect(add.question!.detail).toBe('Folder: .worktrees/feature-one\nBranch: feature/one (from the remote)');
  const { worktree } = await add.run();
  expect(worktree).toBe(join(folder, '.worktrees/feature-one'));
  expect(run(worktree!, 'branch', '--show-current')).toBe('feature/one');
  expect(git('status', '--porcelain')).toBe('');
  expect(await worktreesIn(folder, folder)).toEqual([worktree]);
  await (await plan('add-worktree', { branch: 'brand-new', value: 'my trees/one' })).run();
  expect(git('status', '--porcelain')).toBe('');

  writeFileSync(join(worktree!, 'b.txt'), 'b');
  const remove = await plan('remove-worktree', { value: '.worktrees/feature-one' });
  expect(remove.question!.detail).toContain('  b.txt');
  await remove.run();
  expect(existsSync(worktree!)).toBe(false);
  expect(git('branch', '--list', 'feature/one')).toContain('feature/one');

  mkdirSync(join(folder, 'there'));
  for (const value of ['../outside', '/tmp/x', '.', 'there', '.git/x', '.claude/x']) await expect(plan('add-worktree', { branch: 'x', value }), value).rejects.toThrow();
  await expect(plan('remove-worktree', { value: '.' })).rejects.toThrow('no worktree');
  await expect((await plan('add-worktree', { branch: 'main' })).run()).rejects.toThrow('open in another worktree');
});
