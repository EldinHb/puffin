import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { branchTools, type BranchCalls } from '../src/engine/branch-tools.ts';
import type { PullsOf } from '../src/engine/copies.ts';
import { GitError } from '../src/engine/git.ts';
import { openRepository } from '../src/engine/repositories.ts';
import { Store } from '../src/engine/store.ts';
import { Worktrees } from '../src/engine/worktrees.ts';
import { backCommands, type OldBranches, type Params } from '../src/protocol/index.ts';
import { gitIn } from './git-in.ts';

// Removing old branches, with real git. The remote is beside the project: Puffin does not push to the temporary folder.

/** Runs before each look at which branches are open. */
let meanwhile: () => unknown;
vi.mock('../src/engine/take.ts', async (original) => {
  const take = await original<typeof import('../src/engine/take.ts')>();
  return { ...take, openBranches: (folder: string) => (meanwhile(), take.openBranches(folder)) };
});
/** Stands around each git command of Puffin, and can make it end badly. */
let around: (args: string[], run: () => Promise<string>) => Promise<string>;
vi.mock('../src/engine/git.ts', async (original) => {
  const real = await original<typeof import('../src/engine/git.ts')>();
  return { ...real, git: (...given: Parameters<typeof real.git>) => around(given[1], () => real.git(...given)) };
});

let base: string;
let project: string;
let remote: string;
let store: Store;
let copies: Worktrees;
let repositoryId: string;

const git = (...args: string[]) => gitIn(project, ...args);
const there = (...args: string[]) => gitIn(remote, ...args);
const branchesIn = (folder: string) => gitIn(folder, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n').filter(Boolean);
const tipOf = (name: string) => git('rev-parse', name);

/** A branch from where the folder is now, with one commit of its own. The folder goes back to main. */
function branch(name: string, { push = false, from = 'main', file = name.replace(/\W/g, '-') } = {}) {
  git('switch', '-q', '-c', name, from);
  writeFileSync(join(project, `${file}.txt`), `${name}\n`);
  git('add', '.');
  git('commit', '-qm', `work on ${name}`);
  if (push) git('push', '-q', 'origin', name);
  git('switch', '-q', 'main');
  return tipOf(name);
}
function merge(name: string) {
  git('merge', '-q', '--no-ff', '-m', `merge ${name}`, name);
  git('push', '-q', 'origin', 'main');
}

const list = () => copies.oldBranches(repositoryId);
const rowsOf = ({ branches }: OldBranches) => Object.fromEntries(branches.map((row) => [row.name, row]));
const names = ({ branches }: OldBranches) => branches.map(({ name }) => name).sort();
/** What removes these sides of these branches, exactly as the list shows them. */
function asShown(shown: OldBranches, ...asked: [name: string, sides?: 'here' | 'there'][]): Params<'removeBranches'> {
  const branches = asked.map(([name, sides]) => {
    const row = rowsOf(shown)[name]!;
    const side = (where: 'here' | 'there') => (sides && sides !== where) || !row[where] ? null : { commit: row[where].commit, isIn: row[where].isIn };
    return { name, here: side('here'), there: side('there') };
  });
  return { repositoryId, address: shown.remote?.address ?? null, branches };
}
const remove = async (shown: OldBranches, ...asked: Parameters<typeof asShown> extends [unknown, ...infer Rest] ? Rest : never) => (await copies.removeBranches(asShown(shown, ...asked))).branches;

beforeEach(async () => {
  meanwhile = () => {};
  around = (_, run) => run();
  vi.stubGlobal('fetch', () => Promise.resolve(new Response(null, { status: 404 })));
  const place = join(import.meta.dirname, '../.test-work');
  mkdirSync(place, { recursive: true });
  base = realpathSync.native(mkdtempSync(join(place, 'old-')));
  vi.stubEnv('HOME', base);
  vi.stubEnv('XDG_CONFIG_HOME', '');
  writeFileSync(join(base, '.gitconfig'), '[user]\n\tname = Ada\n\temail = ada@example.com\n[init]\n\tdefaultBranch = main\n');
  project = join(base, 'project');
  remote = join(base, 'remote.git');
  execFileSync('git', ['init', '-q', project]);
  execFileSync('git', ['init', '-q', '--bare', remote]);
  writeFileSync(join(project, 'a.txt'), 'a\n');
  git('add', '.');
  git('commit', '-qm', 'start');
  git('remote', 'add', 'origin', remote);
  git('push', '-q', '-u', 'origin', 'main');
  mkdirSync(join(base, 'data'), { mode: 0o700 });
  store = new Store(join(base, 'data'));
  copies = new Worktrees(store, join(base, 'copies'), join(base, 'data/kept'));
  repositoryId = (await openRepository(store, project)).id;
});
afterEach(() => {
  vi.unstubAllGlobals();
  store.close();
  rmSync(base, { recursive: true, force: true });
});

test('the list says of each branch where it is, what the default branch has, and why one stays', async () => {
  branch('done', { push: true });
  merge('done');
  const zones = branch('zones', { push: true });
  git('branch', '--set-upstream-to=origin/main', 'zones'); // A branch often follows that, and it is still `there` of the same name.
  branch('squashed');
  git('merge', '-q', '--squash', 'squashed');
  git('commit', '-qm', 'squashed it');
  git('push', '-q', 'origin', 'main');
  branch('theirs', { push: true });
  git('branch', '-q', '-D', 'theirs');
  branch('release/2', { push: true });
  git('branch', 'open-elsewhere', 'main');
  git('worktree', 'add', '-q', join(base, 'elsewhere'), 'open-elsewhere');

  const shown = await list();
  expect(shown).toMatchObject({ trunk: 'main', remote: { name: 'origin', address: remote }, more: 0, problem: null });
  expect(names(shown)).toEqual(['done', 'open-elsewhere', 'squashed', 'theirs', 'zones']);
  const rows = rowsOf(shown);
  expect(rows.done).toMatchObject({ last: { title: 'work on done', by: 'Ada' }, here: { isIn: true, own: 0, stays: null }, there: { isIn: true, own: 0, stays: null } });
  expect(rows.zones).toMatchObject({ here: { commit: zones, isIn: false, own: 1, stays: null }, there: { commit: zones, isIn: false, own: 1 } });
  expect(rows.squashed).toMatchObject({ here: { isIn: true, own: 1 }, there: null });
  expect(rows.theirs).toMatchObject({ here: null, there: { isIn: false, own: 1 } });
  expect(rows['open-elsewhere']!.here!.stays).toBe(`It is open in ${join(base, 'elsewhere')}. Switch to another branch there first.`);
});

test('what goes is gone on both sides, and what the default branch does not have stays under a ref of Puffin', async () => {
  branch('done', { push: true });
  merge('done');
  const zones = branch('zones', { push: true });
  git('config', 'branch.zones.description', 'mine');
  const theirs = branch('theirs', { push: true });
  git('branch', '-q', '-D', 'theirs');
  // Only the remote has this commit, as when somebody else made it.
  git('update-ref', '-d', 'refs/remotes/origin/theirs');
  git('reflog', 'expire', '--expire-unreachable=now', '--all');
  git('gc', '-q', '--prune=now');
  expect(() => git('cat-file', '-e', theirs)).toThrow();

  const [done, gone, other] = await remove(await list(), ['done'], ['zones'], ['theirs']);
  expect(done).toEqual({ name: 'done', here: 'removed', there: 'removed', kept: [], problem: null });
  expect(gone).toEqual({ name: 'zones', here: 'removed', there: 'removed', kept: [expect.stringMatching(/^refs\/puffin\/removed\/\w{8}\/zones$/)], problem: null });
  expect(other).toEqual({ name: 'theirs', here: null, there: 'removed', kept: [expect.stringMatching(/\/theirs$/)], problem: null });
  expect([branchesIn(project), branchesIn(remote)]).toEqual([['main'], ['main']]);
  expect([tipOf(gone!.kept[0]!), tipOf(other!.kept[0]!)]).toEqual([zones, theirs]);
  expect(git('for-each-ref', '--format=%(refname)', 'refs/remotes')).toBe('refs/remotes/origin/main');
  expect(() => git('config', '--get-regexp', '^branch\\.zones\\.')).toThrow();

  const said = store.done();
  expect(said.filter(({ about }) => about === 'zones')).toMatchObject([{ what: 'push', by: 'user', chatId: null, commit: zones, facts: ['You removed it in Puffin.', `The branch was removed from ${remote}.`, `Its commits stay in your repository as ${gone!.kept[0]}.`] }]);
  expect(said).toHaveLength(3); // Only what went on the remote.
});

test('only what is exactly as it was shown goes, and one that does not go stops no other', async () => {
  branch('moved-here');
  const movedThere = branch('moved-there', { push: true });
  branch('merged', { push: true });
  merge('merged');
  branch('fine');
  const shown = await list();

  git('branch', '-q', '-f', 'moved-here', 'main');
  there('update-ref', 'refs/heads/moved-there', there('commit-tree', `${movedThere}^{tree}`, '-p', movedThere, '-m', 'more'));
  git('push', '-q', '-f', 'origin', 'main~1:main'); // The merge is taken back, here and there.
  git('reset', '-q', '--hard', 'main~1');
  const outcomes = await remove(shown, ['moved-here'], ['moved-there', 'there'], ['merged'], ['fine']);
  expect(outcomes.map(({ name, here, there: far, problem }) => [name, here, far, problem?.code ?? null])).toEqual([
    ['moved-here', 'stays', null, 'outdated'],
    ['moved-there', null, 'stays', 'outdated'],
    ['merged', 'stays', 'stays', 'outdated'],
    ['fine', 'removed', null, null],
  ]);
  expect(branchesIn(project)).toEqual(['main', 'merged', 'moved-here', 'moved-there']);
  expect(branchesIn(remote)).toEqual(['main', 'merged', 'moved-there']);

  // Asked by name, the default branch and shared ones stay too.
  git('branch', 'develop');
  const commit = tipOf('main');
  const byName = await copies.removeBranches({ repositoryId, address: remote, branches: ['main', 'develop', 'never'].map((name) => ({ name, here: { commit, isIn: true }, there: null })) });
  expect(byName.branches.map(({ here, problem }) => [here, problem?.code])).toEqual([['stays', 'invalid'], ['stays', 'invalid'], ['stays', 'not-found']]);
  expect(branchesIn(project)).toContain('develop');
});

test('a remote at another address than the one that was shown keeps its branches', async () => {
  branch('old', { push: true });
  const shown = await list();
  const other = join(base, 'other.git');
  execFileSync('git', ['clone', '-q', '--bare', remote, other]);
  git('remote', 'set-url', 'origin', other);
  expect(await remove(shown, ['old', 'there'])).toMatchObject([{ there: 'stays', problem: { code: 'outdated', message: 'origin has another address than you saw. old stays there.' } }]);
  expect(branchesIn(other)).toContain('old');
});

test('a part that the remote refuses is told as such, and the rest is gone', async () => {
  branch('locked', { push: true });
  branch('free', { push: true });
  writeFileSync(join(remote, 'hooks/update'), '#!/bin/sh\n[ "$1" != refs/heads/locked ] || { echo "not this one" >&2; exit 1; }\n');
  chmodSync(join(remote, 'hooks/update'), 0o755);
  const [locked, free] = await remove(await list(), ['locked'], ['free']);
  // Here it goes all the same, and its commits stay under a ref.
  expect(locked).toMatchObject({ here: 'removed', there: 'stays', problem: { code: 'command-failed', message: expect.stringContaining('The remote did not remove locked') as string } });
  expect(free).toMatchObject({ here: 'removed', there: 'removed', problem: null });
  expect(branchesIn(remote)).toEqual(['locked', 'main']);
  expect(store.done().map(({ about }) => about)).toEqual(['free']);
  // The ref of what stayed there is for the branch that went here.
  expect(locked!.kept).toHaveLength(1);
});

test('when the remote cannot be asked, the list says so and only branches on this computer go', async () => {
  branch('old', { push: true });
  git('remote', 'set-url', 'origin', 'https://127.0.0.1:1/garden.git'); // Nothing listens there.
  const shown = await list();
  expect(shown.problem).toMatchObject({ code: 'github-unavailable' });
  expect(rowsOf(shown).old).toMatchObject({ here: { stays: null }, there: { stays: 'Puffin could not reach origin, so it stays there.' } });
  const [old] = await remove(shown, ['old']);
  expect(old).toMatchObject({ here: 'removed', there: 'stays', problem: { code: 'github-unavailable' }, kept: [expect.any(String)] });
  expect(branchesIn(project)).toEqual(['main']);
});

test('where git saw a branch that the remote does not have any more goes along, and keeps what only that had', async () => {
  const old = branch('old', { push: true });
  const extra = git('commit-tree', `${old}^{tree}`, '-p', old, '-m', 'somebody pushed this and removed it');
  git('update-ref', 'refs/remotes/origin/old', extra);
  there('update-ref', '-d', 'refs/heads/old');
  const shown = await list();
  expect(rowsOf(shown).old!.there).toBeNull();
  const [outcome] = await remove(shown, ['old']);
  expect(outcome).toMatchObject({ here: 'removed', there: null, problem: null });
  expect(outcome!.kept.map(tipOf).sort()).toEqual([old, extra].sort());
  expect(git('for-each-ref', '--format=%(refname)', 'refs/remotes')).toBe('refs/remotes/origin/main');
});

test('a rebase that comes back to a branch keeps it', async () => {
  branch('turned', { file: 'a' });
  writeFileSync(join(project, 'a.txt'), 'main went on\n');
  git('commit', '-qam', 'main went on');
  git('switch', '-q', 'turned');
  expect(() => git('rebase', 'main')).toThrow();
  expect(rowsOf(await list()).turned!.here!.stays).toBe(`A rebase in ${project} comes back to it. Finish or abort that first.`);
});

test('the pull requests of a remote that has them decide what stays, and what a merged one took in', async () => {
  for (const name of ['from', 'into', 'merged', 'elsewhere', 'undone']) branch(name, { push: true });
  // A merge commit that the default branch does not have: somebody took it off again.
  const undone = git('commit-tree', `${tipOf('undone')}^{tree}`, '-p', 'main', '-m', 'merge undone');
  const tip = tipOf('merged');
  const pull = (number: number, more: object) => ({ number, url: `https://example.com/pull/${number}`, state: 'open' as const, head: tipOf('from'), base: 'main', merge: null, ...more });
  const pulls: PullsOf = (_, asked, branches) => Promise.resolve(asked === 'origin' ? branches.map((name) => ({
    branch: name,
    from: name === 'from' ? [pull(1, {})] : name === 'merged' ? [pull(2, { state: 'merged', head: tip, merge: tipOf('main') })] : name === 'elsewhere' ? [pull(3, { state: 'merged', head: tipOf(name), base: 'into', merge: tipOf('main') })] : name === 'undone' ? [pull(5, { state: 'merged', head: tipOf(name), merge: undone })] : [],
    into: name === 'into' ? [{ number: 4, url: 'https://example.com/pull/4' }] : [],
  })) : null);
  copies.pullsOf = pulls;
  const rows = rowsOf(await list());
  expect(rows.from).toMatchObject({ there: { stays: 'Pull request #1 is open, and removing the branch there would close it.' }, here: { stays: null }, pull: { number: 1, state: 'open' } });
  expect(rows.into!.there!.stays).toBe('Pull request #4 is open and goes into it, so it stays there.');
  expect(rows.merged).toMatchObject({ here: { isIn: true }, there: { isIn: true, stays: null }, pull: { number: 2, state: 'merged' } });
  // Merged into another branch than the default one: that does not have it.
  expect(rows.elsewhere).toMatchObject({ here: { isIn: false }, pull: { number: 3 } });
  expect(rows.undone).toMatchObject({ here: { isIn: false }, there: { isIn: false }, pull: { number: 5, state: 'merged' } });

  copies.pullsOf = () => Promise.reject(new Error('GitHub is away'));
  const away = await list();
  expect(away.problem).not.toBeNull();
  expect(rowsOf(away).into!.there!.stays).toBe('Puffin could not ask GitHub about pull requests, so it stays there.');

  // Without the plugin nobody can tell for a GitHub, and another host has no pull requests to lose.
  copies.pullsOf = undefined;
  expect(rowsOf(await list()).into!.there!.stays).toBeNull();
  // A GitHub that answers: the ssh of the user serves the bare repository.
  writeFileSync(join(base, 'ssh'), `#!/bin/sh\nexec git-upload-pack '${remote}'\n`);
  chmodSync(join(base, 'ssh'), 0o755);
  git('config', '--global', 'core.sshCommand', `'${join(base, 'ssh')}'`);
  git('config', '--global', 'ssh.variant', 'simple');
  git('remote', 'set-url', 'origin', 'git@github.com:garden/greenhouse.git');
  const off = await list();
  expect(off.problem).toMatchObject({ code: 'plugin-off' });
  expect(rowsOf(off).into!.there!.stays).toBe('Git is turned off in Puffin, so it cannot see the pull requests. It stays there.');

  // A GitHub of a company has any name, and says itself what it is.
  git('remote', 'set-url', 'origin', 'git@git.corp.test:garden/greenhouse.git');
  let answer = new Response(null, { status: 401, headers: { 'x-github-enterprise-version': '3.15' } });
  vi.stubGlobal('fetch', () => Promise.resolve(answer));
  expect((await list()).problem).toMatchObject({ code: 'plugin-off' });
  answer = new Response(null, { status: 410 });
  expect(rowsOf(await list()).into!.there!.stays).toBeNull();
  vi.stubGlobal('fetch', () => Promise.reject(new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } })));
  expect((await list()).problem).toMatchObject({ code: 'plugin-off' });

  // A plugin that found no GitHub can have failed to look, so the address that a push goes to decides.
  git('remote', 'set-url', 'origin', 'git@github.com:garden/greenhouse.git');
  copies.pullsOf = () => Promise.resolve(null);
  const lost = await list();
  expect(lost.problem).toMatchObject({ code: 'github-unavailable' });
  expect(rowsOf(lost).into!.there!.stays).toBe('Puffin could not look up the pull requests, so it stays there.');
  expect(await remove(lost, ['into', 'there'])).toMatchObject([{ there: 'stays' }]);
  expect(branchesIn(remote)).toContain('into');
});

test('a chat that goes on there keeps a branch with work of its own, and lets a merged one go', async () => {
  branch('unmerged');
  branch('merged');
  merge('merged');
  store.putProject({ id: 'p', name: 'garden', createdAt: 1, repositories: [{ repositoryId, access: 'change' }], notes: null, studio: null });
  for (const [id, target] of [['one', 'unmerged'], ['two', 'merged']] as const) {
    const worktree = { folder: join(base, id), top: join(base, id), branch: `puffin/${id}`, target, uncommitted: 0, missing: [], kept: [], identity: '', isReady: true };
    store.putChat({ id, projectId: 'p', title: `Chat ${id}`, agentId: 'fake', modelId: 'm', effortId: null, modeId: null, createdAt: 1, updatedAt: 1, waiting: [], repositories: [{ repositoryId, access: 'change', worktree }], worksInFolder: false, limit: null, used: null, rewoundAt: null, removedAt: null });
  }
  const rows = rowsOf(await list());
  expect(rows.unmerged!.here!.stays).toBe('The chat “Chat one” works on it, and the default branch does not have all of it.');
  expect(rows.merged!.here!.stays).toBeNull();
});

test('the branch that somebody opens in that moment comes back', async () => {
  const old = branch('old');
  const shown = await list();
  // As a switch to it between the last look and the removal: git deletes a ref that is open without a word. The second look is the one after.
  let looks = 0;
  meanwhile = () => (++looks === 2 ? git('symbolic-ref', 'HEAD', 'refs/heads/old') : undefined);
  const [outcome] = await remove(shown, ['old']);
  expect(outcome).toMatchObject({ here: 'stays', kept: [], problem: { message: 'old was opened while Puffin removed it, so it stays.' } });
  expect(tipOf('old')).toBe(old);
  expect(git('for-each-ref', '--format=%(refname)', 'refs/puffin')).toBe('');
});

test('nothing goes while an Accept in the repository is half done', async () => {
  const old = branch('old');
  const shown = await list();
  // As after a crash: an Accept moved a branch, and is not written down as done.
  store.putJob({ kind: 'accept', id: 'x', chatId: 'c', takes: [{ repositoryId, repository: project, branch: 'old', isNewBranch: false, from: tipOf('main'), to: old, newer: 0, of: 'x', at: { folder: null, places: [] } }], puts: [], messages: {} } as never);
  expect(await remove(shown, ['old'])).toMatchObject([{ here: 'stays', problem: { code: 'cannot-accept', message: 'An Accept in this repository is half done, so nothing was removed.' } }]);
  expect(tipOf('old')).toBe(old);
});

test('a list has 300 rows at most, with those on this computer first', async () => {
  const main = tipOf('main');
  const made = (folder: string, names: string[]) => execFileSync('git', ['-C', folder, 'update-ref', '--stdin'], { input: names.map((name) => `create refs/heads/${name} ${main}\n`).join('') });
  made(project, Array.from({ length: 299 }, (_, at) => `old-${at}`));
  made(remote, ['far-1', 'far-2', 'far-3']);
  const shown = await list();
  expect([shown.branches.length, shown.more, shown.branches.filter(({ here }) => here).length]).toEqual([300, 2, 299]);
});

test('a remote that deletes and then does not answer for a branch keeps the commit in this repository', async () => {
  const old = branch('old', { push: true });
  git('branch', '-q', '-D', 'old');
  git('update-ref', '-d', 'refs/remotes/origin/old');
  // The ssh of the user: a server whose answer to a push names no branch, as when the line breaks in the middle of it.
  const server = join(base, 'server.cjs');
  writeFileSync(server, `
const { execFileSync, spawnSync } = require('node:child_process');
const { readSync, writeSync } = require('node:fs');
const repo = ${JSON.stringify(remote)};
if (!process.argv.at(-1).startsWith('git-receive-pack')) process.exit(spawnSync('git', ['upload-pack', repo], { stdio: 'inherit' }).status);
const pkt = (text) => (Buffer.byteLength(text) + 4).toString(16).padStart(4, '0') + text;
const refs = execFileSync('git', ['-C', repo, 'for-each-ref', '--format=%(objectname) %(refname)'], { encoding: 'utf8' }).trim().split('\\n');
writeSync(1, refs.map((ref, at) => pkt(ref + (at ? '' : '\\0report-status delete-refs') + '\\n')).join('') + '0000');
let said = '';
const buffer = Buffer.alloc(65536);
while (!said.endsWith('0000')) said += buffer.toString('utf8', 0, readSync(0, buffer));
for (const [, ref] of said.matchAll(/ 0{40} (refs\\/heads\\/[^\\0\\n]+?)(?=\\0|\\n|[0-9a-f]{4}[0-9a-f]{40}|0000)/g)) execFileSync('git', ['-C', repo, 'update-ref', '-d', ref]);
writeSync(1, pkt('unpack ok\\n') + '0000');
`);
  git('config', '--global', 'core.sshCommand', `'${process.execPath}' '${server}'`);
  git('config', '--global', 'ssh.variant', 'simple');
  git('remote', 'set-url', 'origin', 'git@example.com:garden.git');
  const [outcome] = await remove(await list(), ['old']);
  expect(branchesIn(remote)).toEqual(['main']);
  expect(outcome).toMatchObject({ there: 'removed', problem: null });
  expect(outcome!.kept.map(tipOf)).toEqual([old]);
});

test('a branch that moves between the look and the removal stays, here and on the remote', async () => {
  branch('here');
  const far = branch('far', { push: true });
  git('branch', '-q', '-D', 'far');
  const shown = await list();
  // The first look at the open branches is the last thing before anything is removed.
  let looks = 0;
  let newer = '';
  meanwhile = () => {
    if (++looks !== 1) return;
    git('update-ref', 'refs/heads/here', git('commit-tree', 'here^{tree}', '-p', 'here', '-m', 'newer here'));
    newer = there('commit-tree', `${far}^{tree}`, '-p', far, '-m', 'newer there');
    there('update-ref', 'refs/heads/far', newer);
  };
  const [here, gone] = await remove(shown, ['here'], ['far']);
  expect(here).toMatchObject({ here: 'stays', kept: [], problem: { code: 'outdated' } });
  expect(gone).toMatchObject({ there: 'stays', kept: [], problem: { code: 'outdated' } });
  expect(git('log', '-1', '--format=%s', 'here')).toBe('newer here');
  expect(there('rev-parse', 'far')).toBe(newer);
  expect(git('for-each-ref', '--format=%(refname)', 'refs/puffin')).toBe('');
});

test('of three, the one that the remote refuses stays there, and every commit can still be reached', async () => {
  const tips = ['one', 'two', 'three'].map((name) => branch(name, { push: true }));
  writeFileSync(join(remote, 'hooks/update'), '#!/bin/sh\n[ "$1" != refs/heads/two ] || exit 1\n');
  chmodSync(join(remote, 'hooks/update'), 0o755);
  const outcomes = await remove(await list(), ['one'], ['two'], ['three']);
  expect(outcomes.map(({ there: far }) => far)).toEqual(['removed', 'stays', 'removed']);
  expect(branchesIn(remote)).toEqual(['main', 'two']);
  git('reflog', 'expire', '--expire-unreachable=now', '--all');
  git('gc', '-q', '--prune=now');
  expect(outcomes.flatMap(({ kept }) => kept.map(tipOf))).toEqual(tips);
});

test('a branch without commits of its own goes without a ref, and one that a bisect comes back to stays', async () => {
  git('branch', 'fresh');
  branch('searched', { file: 'a' });
  git('switch', '-q', 'searched');
  git('bisect', 'start');
  git('switch', '-q', '--detach', 'main');
  const shown = await list();
  expect(rowsOf(shown).searched!.here!.stays).toBe(`A bisect in ${project} comes back to it. Finish or abort that first.`);
  expect(await remove(shown, ['fresh'])).toMatchObject([{ here: 'removed', kept: [], problem: null }]);
  expect(branchesIn(project)).toEqual(['main', 'searched']);
});

test('the default branch and shared ones stay on the remote too, asked by name', async () => {
  for (const name of ['develop', 'release/1', 'next']) git('push', '-q', 'origin', `main:refs/heads/${name}`);
  there('symbolic-ref', 'HEAD', 'refs/heads/next'); // A default branch with a name that nobody shares by habit.
  const commit = tipOf('main');
  const side = { commit, isIn: true };
  const all = ['main', 'develop', 'release/1', 'next'];
  const { branches } = await copies.removeBranches({ repositoryId, address: remote, branches: all.map((name) => ({ name, here: null, there: side })) });
  expect(branches.map(({ there: far, problem }) => [far, problem?.code])).toEqual(all.map(() => ['stays', 'invalid']));
  expect(branchesIn(remote).sort()).toEqual([...all].sort());

  const calls: BranchCalls = { mayChange: () => true, list: (id) => copies.oldBranches(id), asksNothing: () => true, ask: () => Promise.resolve(true), remove: (params) => copies.removeBranches(params) };
  const tool = branchTools([{ id: repositoryId, name: 'garden' }] as never, calls, new AbortController().signal).find(({ name }) => name === 'remove_branches')!;
  expect(await tool.call({ branches: all, where: 'both' } as never)).toContain('Nothing was removed, and the user was not asked.');
  expect(branchesIn(remote).sort()).toEqual([...all].sort());
});

test('names with slashes and signs go, and the command that Puffin tells brings each one back', async () => {
  const names = ['feature/deep/er', `we$ird'"(x);&`, 'émoji-🌿', 'zero\u200bwidth', '-dash', '-D'];
  const tips = names.map((name, at) => {
    const commit = branch(`made-${at}`);
    git('update-ref', `refs/heads/${name}`, commit);
    git('update-ref', '-d', `refs/heads/made-${at}`);
    git('push', '-q', 'origin', `refs/heads/${name}:refs/heads/${name}`);
    return commit;
  });
  const shown = await list();
  const outcomes = await remove(shown, ...names.map((name): [string] => [name]));
  expect(outcomes.map(({ here, there: far, problem }) => [here, far, problem])).toEqual(names.map(() => ['removed', 'removed', null]));
  expect([branchesIn(project), branchesIn(remote)]).toEqual([['main'], ['main']]);
  // As the panel says it, typed in a shell.
  for (const [at, { name, kept }] of outcomes.entries()) {
    for (const command of backCommands(name, kept, false)) execFileSync('/bin/sh', ['-c', command], { cwd: project, stdio: 'pipe' });
    expect(git('rev-parse', `refs/heads/${names[at]}`)).toBe(tips[at]);
  }
});

test('the command that the agent gets to bring a branch back also works for one that begins with a dash', async () => {
  const tip = branch('old', { push: true });
  git('update-ref', 'refs/heads/-x', tip);
  const calls: BranchCalls = { mayChange: () => true, list: (id) => copies.oldBranches(id), asksNothing: () => true, ask: () => Promise.resolve(true), remove: (params) => copies.removeBranches(params) };
  const tool = branchTools([{ id: repositoryId, name: 'garden' }] as never, calls, new AbortController().signal).find(({ name }) => name === 'remove_branches')!;
  const said = (await tool.call({ branches: ['-x', 'old'], where: 'both' } as never)) as string;
  const commands = said.split('\n').filter((line) => line.startsWith('- git ')).map((line) => line.slice(2));
  expect(commands).toHaveLength(2);
  for (const command of commands) execFileSync('/bin/sh', ['-c', command], { cwd: project, stdio: 'pipe' });
  expect([git('rev-parse', 'refs/heads/-x'), tipOf('old')]).toEqual([tip, tip]);
});

test('a merge that was taken off the default branch since counts no more, also before this computer fetched that', async () => {
  const old = branch('old', { push: true });
  merge('old');
  const shown = await list();
  expect(rowsOf(shown).old).toMatchObject({ here: { isIn: true }, there: { isIn: true } });
  // Somebody else rewrites main. Here the folder goes back too, and only `origin/main` still has the merge.
  const other = join(base, 'other');
  execFileSync('git', ['clone', '-q', remote, other]);
  gitIn(other, 'reset', '-q', '--hard', 'HEAD~1');
  gitIn(other, 'commit', '-qm', 'another way', '--allow-empty');
  gitIn(other, 'push', '-q', '-f', 'origin', 'main');
  git('reset', '-q', '--hard', 'main~1');
  const seen = tipOf('origin/main');

  // While the new main cannot be fetched, nobody can tell what it has. The one here still says what it says.
  around = (args, run) => (args[0] === 'fetch' ? Promise.reject(new Error('no network')) : run());
  const blind = await list();
  expect(blind.problem).toMatchObject({ code: 'github-unavailable' });
  expect(rowsOf(blind).old).toMatchObject({ here: { isIn: false, own: 1 }, there: { isIn: false, own: null } });

  around = (_, run) => run();
  expect(await remove(shown, ['old'])).toMatchObject([{ here: 'stays', there: 'stays', problem: { code: 'outdated' } }]);
  expect([branchesIn(project), branchesIn(remote)]).toEqual([['main', 'old'], ['main', 'old']]);
  expect(rowsOf(await list()).old).toMatchObject({ there: { commit: old, isIn: false, own: 1 } });
  // What the user's git saw stays as it was, and nothing of the look stays behind.
  expect([tipOf('origin/main'), git('for-each-ref', '--format=%(refname)', 'refs/puffin')]).toEqual([seen, '']);
});

test('a removal here that ends badly keeps the commits, unless the branch still has them', async () => {
  const tips = Object.fromEntries(['gone', 'again', 'blind'].map((name) => [name, branch(name)]));
  const unrelated = git('commit-tree', 'main^{tree}', '-m', 'unrelated');
  const shown = await list();
  let isBlind = false;
  around = async (args, run) => {
    if (isBlind && args.includes('refs/heads/blind^{commit}')) throw new Error('git cannot read');
    // Killed while it dropped the settings of a branch that is gone.
    if (args.includes('--remove-section')) throw new GitError('config', null, '');
    const name = args[0] === 'update-ref' && args.includes('-d') ? /^refs\/heads\/(.+)$/.exec(args.at(-2)!)?.[1] : undefined;
    if (name === undefined) return run();
    if (name === 'blind') isBlind = true;
    else await run();
    if (name === 'again') git('update-ref', 'refs/heads/again', unrelated);
    throw new Error('git ended');
  };
  const [gone, again, blind] = await remove(shown, ['gone'], ['again'], ['blind']);
  expect(gone).toMatchObject({ here: 'removed', problem: null });
  expect(again).toMatchObject({ here: 'stays', problem: { code: 'outdated' } });
  expect(blind).toMatchObject({ here: 'stays', problem: { code: 'command-failed' } });
  around = (_, run) => run();
  expect([gone, again, blind].map((one) => one!.kept.map(tipOf))).toEqual([[tips.gone], [tips.again], [tips.blind]]);
  expect(branchesIn(project)).toEqual(['again', 'blind', 'main']);
});

test('a branch that somebody makes again in that moment keeps the commits of the old one', async () => {
  const old = branch('old');
  const unrelated = git('commit-tree', 'main^{tree}', '-m', 'unrelated');
  const shown = await list();
  let looks = 0;
  meanwhile = () => {
    if (++looks !== 2) return;
    git('update-ref', 'refs/heads/old', unrelated);
    git('symbolic-ref', 'HEAD', 'refs/heads/old');
  };
  const [outcome] = await remove(shown, ['old']);
  expect(outcome).toMatchObject({ here: 'stays', problem: { message: 'old was made again while Puffin removed it, so it stays.' } });
  expect([tipOf('old'), ...outcome!.kept.map(tipOf)]).toEqual([unrelated, old]);
});

test('when the answer of a removal on the remote is lost, the commits are kept unless it is still there', async () => {
  const tips = Object.fromEntries(['made-again', 'lost'].map((name) => [name, branch(name, { push: true })]));
  git('branch', '-q', '-D', 'made-again', 'lost'); // Only the remote has them.
  // The remote removes, and breaks off before it says so. For one of them somebody makes it again in between.
  writeFileSync(join(remote, 'hooks/reference-transaction'), `#!/bin/sh
[ "$1" = committed ] || exit 0
while read -r old new ref; do
  case "$new" in *[!0]*) continue ;; esac
  [ "$ref" != refs/heads/made-again ] || git -c core.hooksPath=/dev/null update-ref "$ref" refs/heads/main
  kill -9 $PPID
done
`);
  chmodSync(join(remote, 'hooks/reference-transaction'), 0o755);
  const [again] = await remove(await list(), ['made-again']);
  expect(again).toMatchObject({ there: 'stays', problem: { code: 'outdated', message: expect.stringContaining('Puffin got no answer') as string } });
  expect(again!.kept.map(tipOf)).toEqual([tips['made-again']]);
  const [lost] = await remove(await list(), ['lost']);
  expect(lost).toMatchObject({ there: 'removed', problem: null });
  expect(lost!.kept.map(tipOf)).toEqual([tips.lost]);
  expect(branchesIn(remote)).toEqual(['made-again', 'main']);
});

test('a remote in a folder has no pull requests, also as a file address, and no computer is asked about it', async () => {
  branch('old', { push: true });
  const asked: unknown[] = [];
  vi.stubGlobal('fetch', (url: unknown) => (asked.push(url), Promise.reject(new TypeError('no network'))));
  git('remote', 'set-url', 'origin', `file://${remote}`);
  const shown = await list();
  expect(shown.problem).toBeNull();
  expect(rowsOf(shown).old!.there!.stays).toBeNull();
  expect(await remove(shown, ['old'])).toMatchObject([{ here: 'removed', there: 'removed', problem: null }]);
  expect(asked).toEqual([]);
});
