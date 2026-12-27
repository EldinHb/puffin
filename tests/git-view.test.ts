import { execFileSync } from 'node:child_process';
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, expect, test, vi } from 'vitest';
import { gitPlugin } from '../src/plugins/git/engine.ts';
import type { GitState } from '../src/plugins/git/contract.ts';
import { eventually, firstOf, online, openTrusted, stop, type TestClient } from './engine-client.ts';
import { changesNothing, git, gitIn, home, project, read, startReal, write } from './worktree-client.ts';
import { doneOf, wentOut } from './went-out.ts';

// The git view with real git, and a bare repository on this computer as the other side.

const g = gitPlugin;
let client: TestClient;
let one: { repositoryId: string };
let remote: string;
let states: GitState[];

const problem = (work: Promise<unknown>) => work.then(() => 'It worked.', (error: Error) => error.message);
const now = () => states.at(-1)!;
const files = () => now().files.map(({ path, change, staged, from }) => `${path} ${change} ${staged}${from ? ` from ${from}` : ''}`);
const other = () => join(home, 'other');
/** A commit of someone else on the other side. */
function theirs(path: string, text: string) {
  if (!existsSync(other())) gitIn(home, 'clone', '-q', remote, other());
  gitIn(other(), 'pull', '-q');
  write(path, text, other());
  gitIn(other(), 'add', '.');
  gitIn(other(), 'commit', '-qm', `their ${path}`);
  gitIn(other(), 'push', '-q');
}
const hook = (name: string, script: string) => {
  mkdirSync(join(project, '.git/hooks'), { recursive: true });
  writeFileSync(join(project, '.git/hooks', name), `#!/bin/sh\n${script}\n`);
  chmodSync(join(project, '.git/hooks', name), 0o755);
};

beforeEach(async () => {
  stop();
  remote = join(home, 'remote.git');
  gitIn(home, 'init', '-q', '--bare', remote);
  git('remote', 'add', 'origin', remote);
  git('push', '-qu', 'origin', 'main');
  await startReal([g]);
  client = await online();
  one = { repositoryId: firstOf(client, await openTrusted(client, project)).id };
  states = await client.watch(g, 'state', one);
  await eventually(() => expect(states.length).toBeGreaterThan(0));
});

test('the state follows the terminal, with what is staged in part, renamed and in conflict', async () => {
  expect(now()).toMatchObject({ branch: 'main', head: git('rev-parse', 'HEAD'), busyWith: null, upstream: { name: 'origin/main', ahead: 0, behind: 0 }, unpushed: [], files: [] });
  write('a.txt', 'one\nmine\nthree\nfour\nfive\n');
  git('add', 'a.txt');
  write('a.txt', 'one\nmore\nthree\nfour\nfive\n');
  git('mv', 'b.txt', 'c.txt');
  write('dir/new name.txt', 'new');
  await eventually(() => expect(files()).toEqual(['a.txt changed part', 'c.txt renamed yes from b.txt', 'dir/new name.txt added no']));
  git('commit', '-qam', 'all of it');
  await eventually(() => expect(now()).toMatchObject({ upstream: { ahead: 1 }, unpushed: [{ title: 'all of it', author: 'Ada' }], files: [{ path: 'dir/new name.txt' }] }));

  git('switch', '-qc', 'side', 'HEAD~1');
  write('a.txt', 'other\n');
  git('commit', '-qam', 'side');
  await eventually(() => expect(now()).toMatchObject({ branch: 'side', upstream: null, unpushed: [{ title: 'side' }] }));
  expect(await problem(Promise.resolve().then(() => git('merge', 'main')))).toContain('failed');
  await eventually(() => expect([now().busyWith, files()[0]]).toEqual(['merge', 'a.txt conflict no']));
  expect(await problem(client.call(g, 'commit', { ...one, message: 'x' }))).toContain('merge is not finished');
  write('a.txt', 'half solved\n');
  await client.call(g, 'giveUp', one);
  await eventually(() => expect([now().busyWith, files()]).toEqual([null, ['dir/new name.txt added no']]));
  expect(read('a.txt')).toBe('other\n');
  const { kept } = await client.ask('listKept', {});
  expect(kept.map(({ kind, files, place }) => [kind, files, read('a.txt', place)])).toEqual([['replaced-by-git', ['a.txt', 'c.txt', 'dir/new name.txt'], 'half solved\n']]);
});

test('a file that was changed already and changes again is told, so that an open diff can follow', async () => {
  write('a.txt', 'one\n');
  await eventually(() => expect(files()).toEqual(['a.txt changed no']));
  const first = now().files[0]!.version;
  write('a.txt', 'two\n');
  await eventually(() => expect(now().files[0]!.version).not.toBe(first));
  git('add', 'a.txt');
  write('a.txt', 'three\n');
  await eventually(() => expect(files()).toEqual(['a.txt changed part']));
  const [before, count] = [now().files[0]!.version, states.length];
  // Only what is staged differs, and not the file.
  git('update-index', '--cacheinfo', `100644,${git('rev-parse', 'HEAD:b.txt')},a.txt`);
  await eventually(() => expect(now().files[0]!.version).not.toBe(before));
  expect(states.length).toBeGreaterThan(count);
});

test('looking and planning change nothing', async () => {
  write('a.txt', 'mine\n');
  write('b.txt', 'mine\n');
  git('add', 'b.txt');
  git('branch', 'summer');
  await changesNothing(async () => {
    await client.watch(g, 'state', one);
    expect(await client.call(g, 'diff', { ...one, path: 'a.txt', part: 'rest' })).toEqual({ before: 'one\ntwo\nthree\nfour\nfive\n', after: 'mine\n', omitted: null });
    expect(await client.call(g, 'diff', { ...one, path: 'a.txt', part: 'commit' })).toMatchObject({ after: 'one\ntwo\nthree\nfour\nfive\n' });
    expect(await client.call(g, 'diff', { ...one, path: 'b.txt', part: 'commit' })).toEqual({ before: 'b\n', after: 'mine\n', omitted: null });
    expect((await client.call(g, 'branches', one)).branches.map(({ name, isHere, isMerged }) => [name, isHere, isMerged])).toEqual([['main', true, true], ['summer', true, true]]);
    expect(await client.call(g, 'planPush', one)).toBeNull();
    for (const path of ['../other/x', '.git/config']) expect(await problem(client.call(g, 'diff', { ...one, path, part: 'rest' }))).not.toBe('It worked.');
  });
  writeFileSync(join(project, 'image'), Buffer.from([0, 1]));
  expect(await client.call(g, 'diff', { ...one, path: 'image', part: 'rest' })).toEqual({ before: null, after: null, omitted: 'binary' });
});

test('staging whole files, and a commit in the user’s name with their hooks', async () => {
  write('a.txt', 'mine\n');
  write('*.txt', 'a name with a star\n');
  git('rm', '-q', '--cached', 'b.txt');
  await client.call(g, 'stage', { ...one, paths: ['*.txt'], isStaged: true });
  expect(git('diff', '--cached', '--name-only').split('\n')).toEqual(['*.txt', 'b.txt']);
  await client.call(g, 'stage', { ...one, paths: ['b.txt', 'a.txt'], isStaged: true });
  await client.call(g, 'stage', { ...one, paths: ['*.txt'], isStaged: false });
  expect(git('diff', '--cached', '--name-only')).toBe('a.txt');

  hook('pre-commit', 'echo "\\033[31mno tabs\\033[0m please" >&2; exit 1');
  const before = git('rev-parse', 'HEAD');
  expect(await problem(client.call(g, 'commit', { ...one, message: 'mine' }))).toBe('no tabs please');
  expect([git('rev-parse', 'HEAD'), git('diff', '--cached', '--name-only')]).toEqual([before, 'a.txt']);
  hook('pre-commit', 'read answer; exit 0'); // It asks something, and nobody answers.
  const { commit } = await client.call(g, 'commit', { ...one, message: 'Mine\n\n#12 stays' });
  expect(git('show', '-s', '--format=%H|%an|%B', 'HEAD')).toBe(`${commit}|Ada|Mine\n\n#12 stays`);
  expect(await problem(client.call(g, 'commit', { ...one, message: 'nothing' }))).toContain('nothing added to commit');
});

test('discarding goes through what Accept uses, and comes back', async () => {
  write('a.txt', 'mine\n');
  git('mv', 'b.txt', 'c.txt');
  write('new.txt', 'new\n');
  const before = git('status', '--porcelain');
  const { undo, saved } = await client.call(g, 'discard', { ...one, paths: ['a.txt', 'c.txt', 'new.txt'] });
  expect([git('status', '--porcelain'), read('b.txt'), saved]).toEqual(['', 'b\n', []]);
  await client.call(g, 'bringBack', { ...one, undo });
  expect([git('status', '--porcelain'), read('new.txt'), existsSync(join(project, 'b.txt'))]).toEqual([before, 'new\n', false]);
  await changesNothing(async () => {
    for (const paths of [['../x'], ['.git/config'], ['.env']]) expect(await problem(client.call(g, 'discard', { ...one, paths }))).not.toBe('It worked.');
  });
});

test('branches: new, switched to, from the other side, and removed only when nothing is lost', async () => {
  theirs('their.txt', 'x\n');
  gitIn(other(), 'push', '-q', 'origin', 'HEAD:refs/heads/feature/x');
  await client.call(g, 'fetch', one);
  await eventually(() => expect(now().upstream).toMatchObject({ behind: 1, fetchedAt: expect.any(Number) as number }));
  write('mine.txt', 'mine\n');
  const name = (await client.call(g, 'branches', one)).branches.find(({ isHere }) => !isHere)!.name;
  expect(name).toBe('origin/feature/x');
  hook('post-checkout', 'echo "$3" > hooked.txt');
  await client.call(g, 'switchTo', { ...one, branch: name, isNew: false });
  await eventually(() => expect(now()).toMatchObject({ branch: 'feature/x', upstream: { name: 'origin/feature/x' } }));
  expect([read('their.txt'), read('mine.txt'), read('hooked.txt')]).toEqual(['x\n', 'mine\n', '1\n']);

  await client.call(g, 'switchTo', { ...one, branch: 'topic', isNew: true });
  for (const branch of ['main', 'with space', '-d']) expect(await problem(client.call(g, 'switchTo', { ...one, branch, isNew: true })), branch).not.toBe('It worked.');
  write('topic.txt', 'topic\n');
  git('add', 'topic.txt');
  git('commit', '-qm', 'topic');
  expect(await problem(client.call(g, 'removeBranch', { ...one, branch: 'topic' }))).toContain('is open in');
  await client.call(g, 'switchTo', { ...one, branch: 'main', isNew: false });
  expect(await problem(client.call(g, 'removeBranch', { ...one, branch: 'topic' }))).toContain('nowhere else');
  await client.call(g, 'removeBranch', { ...one, branch: 'feature/x' });
  expect(git('branch', '--format=%(refname:short)').split('\n')).toEqual(['main', 'topic']);
  write('topic.txt', 'in the way\n');
  await changesNothing(async () => expect(await problem(client.call(g, 'switchTo', { ...one, branch: 'topic', isNew: false }))).toContain('topic.txt'));
});

test('a pull goes forward, asks when both sides have new commits, and leaves nothing half done', async () => {
  theirs('their.txt', 'x\n');
  write('mine.txt', 'mine\n');
  hook('post-merge', 'echo merged > hooked.txt');
  await client.call(g, 'pull', { ...one, how: null });
  expect([read('their.txt'), read('hooked.txt'), git('rev-list', '--count', '@{u}..')]).toEqual(['x\n', 'merged\n', '0']);
  rmSync(join(project, 'hooked.txt'));
  git('add', '.');
  git('commit', '-qm', 'mine');
  theirs('more.txt', 'y\n');
  expect(await problem(client.call(g, 'pull', { ...one, how: null }))).toContain('both have new commits');
  await client.call(g, 'pull', { ...one, how: 'rebase' });
  expect(git('log', '-3', '--format=%s').split('\n')).toEqual(['mine', 'their more.txt', 'their their.txt']);
  theirs('mine.txt', 'their version\n');
  await client.call(g, 'fetch', one);
  await changesNothing(async () => expect(await problem(client.call(g, 'pull', { ...one, how: 'merge' }))).toContain('changed the same lines in mine.txt'));
  git('switch', '-qc', 'alone');
  expect(await problem(client.call(g, 'pull', { ...one, how: null }))).toContain('only on this computer');
});

const pushes = () => gitIn(remote, 'for-each-ref', '--format=%(refname:short) %(contents:subject)').split('\n');
test('a push does exactly what was shown, once, and never with force', async () => {
  const commit = (text: string) => {
    write('a.txt', text);
    git('commit', '-qam', text);
  };
  commit('first');
  const plan = (await client.call(g, 'planPush', one))!;
  expect(plan).toMatchObject({ address: remote, branch: 'main', isNewBranch: false, commits: [{ title: 'first' }], more: 0 });
  commit('second');
  expect(await problem(client.call(g, 'push', { ...one, planId: plan.planId }))).toContain('Nothing was pushed');
  expect(pushes()).toEqual(['main start']);
  git('commit', '-q', '--amend', '-m', 'PASSWORD=mice-and-cheese');
  const withKey = (await client.call(g, 'planPush', one))!;
  expect(await problem(client.call(g, 'push', { ...one, planId: withKey.planId }))).toContain('looks like a key');
  expect(pushes()).toEqual(['main start']);
  git('commit', '-q', '--amend', '-m', 'second');
  hook('pre-push', 'echo pushed >> ../pushes');
  git('tag', '-am', 'tag', 'v1');
  git('config', 'push.followTags', 'true');
  const next = (await client.call(g, 'planPush', one))!;
  const twice = await Promise.all([1, 2].map(() => problem(client.call(g, 'push', { ...one, planId: next.planId }))));
  expect(twice.filter((said) => said === 'It worked.')).toHaveLength(1);
  expect([read('pushes', home), pushes()]).toEqual(['pushed\n', ['main second']]);
  expect(await client.call(g, 'planPush', one)).toBeNull();

  // A new branch, with a password in the address that nobody sees.
  git('switch', '-qc', 'topic');
  commit('third');
  const made = (await client.call(g, 'planPush', one))!;
  expect(made).toMatchObject({ branch: 'topic', isNewBranch: true, commits: [{ title: 'third' }] });
  await client.call(g, 'push', { ...one, planId: made.planId });
  await eventually(() => expect(now().upstream).toMatchObject({ name: 'origin/topic', ahead: 0 }));

  // Someone else was first.
  git('switch', '-q', 'main');
  commit('fourth');
  theirs('their.txt', 'x\n');
  const late = (await client.call(g, 'planPush', one))!;
  expect(await problem(client.call(g, 'push', { ...one, planId: late.planId }))).toContain('Nothing was pushed');
  expect(pushes()).toContain('main their their.txt');
  await client.call(g, 'fetch', one);
  expect(await problem(client.call(g, 'planPush', one))).toContain('other side');
  git('remote', 'set-url', 'origin', 'https://ada:secret@example.invalid/x.git');
  git('update-ref', '-d', 'refs/remotes/origin/main');
  expect((await client.call(g, 'planPush', one))!.address).toBe('https://example.invalid/x.git');

  // Only what went is in the record.
  expect(await wentOut(client, 'secret')).toEqual(['user: push', 'user: push']);
  expect(await doneOf(client)).toMatchObject([{ about: 'main', facts: [`It went to ${remote}.`] }, { about: 'topic', chatId: null, commit: git('rev-parse', 'topic') }]);
});

test('a hook of another kind of push says no, and that is what the user reads', async () => {
  writeFileSync(join(remote, 'hooks/pre-receive'), '#!/bin/sh\necho "this branch is protected"; exit 1\n', { mode: 0o755 });
  write('a.txt', 'mine\n');
  git('commit', '-qam', 'mine');
  const { planId } = (await client.call(g, 'planPush', one))!;
  expect(await problem(client.call(g, 'push', { ...one, planId }))).toContain('this branch is protected');
  expect(pushes()).toEqual(['main start']);
});

test('while it works the engine knows, and it ends when the plugin is turned off', async () => {
  hook('pre-commit', 'echo $$ > pid; sleep 60');
  write('a.txt', 'mine\n');
  git('add', '.');
  const commit = problem(client.call(g, 'commit', { ...one, message: 'slow' }));
  await eventually(() => expect(existsSync(join(project, 'pid')) && read('pid').trim()).toBeTruthy());
  expect(client.state.plugins.find(({ id }) => id === 'git')!.running).toEqual(['a commit']);
  await client.ask('setPlugin', { pluginId: 'git', isOn: false });
  expect(await commit).not.toBe('It worked.');
  await vi.waitFor(() => expect(() => process.kill(Number(read('pid')), 0)).toThrow());
  expect(existsSync(join(project, '.git/index.lock'))).toBe(false);
});

test('without git or a commit it says what to do, and GitHub is honest about not being there', async () => {
  const plain = join(home, 'plain');
  write('x.txt', 'x', plain);
  const without = { repositoryId: firstOf(client, await openTrusted(client, plain)).id };
  expect(await problem(client.watch(g, 'state', without))).toContain('not in a git repository');
  gitIn(plain, 'init', '-q');
  const fresh = await client.watch(g, 'state', without);
  await eventually(() => expect(fresh.at(-1)).toMatchObject({ branch: 'main', head: null, files: [{ path: 'x.txt', change: 'added', staged: 'no' }] }));
  await client.call(g, 'stage', { ...without, paths: ['x.txt'], isStaged: true });
  await client.call(g, 'stage', { ...without, paths: ['x.txt'], isStaged: false });
  expect(await problem(client.call(g, 'discard', { ...without, paths: ['x.txt'] }))).toContain('no commit yet');
  await client.call(g, 'stage', { ...without, paths: ['x.txt'], isStaged: true });
  await client.call(g, 'commit', { ...without, message: 'first' });
  await eventually(() => expect(fresh.at(-1)).toMatchObject({ files: [], unpushed: [{ title: 'first' }] }));
  expect(await problem(client.call(g, 'planPush', without))).toContain('no remote yet');
  const issues = await client.watch(g, 'issues', { ...one, text: '' });
  await eventually(() => expect(issues.at(-1)!.problem!.code).toBe('github-unavailable'));
});

test('what a program still writes in a file that was discarded is told, until the user has seen it', async () => {
  write('a.txt', 'mine\n');
  const held = openSync(join(project, 'a.txt'), 'a');
  await client.call(g, 'discard', { ...one, paths: ['a.txt'] });
  writeSync(held, 'and more\n');
  closeSync(held);
  await eventually(() => expect(now().saved).toHaveLength(1));
  const [late] = now().saved;
  expect([late!.path, readFileSync(late!.place, 'utf8'), read('a.txt').includes('mine')]).toEqual(['a.txt', 'mine\nand more\n', false]);
  await client.call(g, 'forgetSaved', one);
  await eventually(() => expect(now().saved).toEqual([]));
  const { kept } = await client.ask('listKept', {});
  expect(kept).toContainEqual(expect.objectContaining({ kind: 'replaced-by-git', files: ['a.txt'] }));
});

test('all commits come in pages, which stay the same when a commit is added', async () => {
  const main = git('rev-parse', 'HEAD');
  // 250 commits at once, the newest last, and a branch that comes in through a merge.
  const many = Array.from({ length: 250 }, (_, at) => `commit refs/heads/main\ncommitter Ada <ada@example.com> ${1_700_000_000 + at} +0000\ndata <<END\nnumber ${at + 1}\nEND\n${at ? '' : `from ${main}\n`}`);
  execFileSync('git', ['fast-import', '--quiet', '--force'], { cwd: project, input: `${many.join('\n')}\n` });
  const whole = () => git('log', '--format=%H').split('\n');
  const before = whole();
  const first = await client.call(g, 'log', { ...one, after: null });
  expect(first.commits).toHaveLength(100);
  expect(first.commits[0]).toEqual({ id: before[0], title: 'number 250', author: 'Ada', at: 1_700_000_249_000 });

  git('switch', '-qc', 'side', 'HEAD~2');
  git('commit', '-q', '--allow-empty', '-m', 'on the side');
  git('switch', '-q', 'main');
  git('merge', '-q', '--no-ff', '-m', 'together', 'side');
  const second = await client.call(g, 'log', { ...one, after: first.next });
  const third = await client.call(g, 'log', { ...one, after: second.next });
  expect([...first.commits, ...second.commits, ...third.commits].map(({ id }) => id)).toEqual(before);
  expect(third.next).toBeNull();

  const titles = async (about: object) => (await client.call(g, 'log', { ...one, after: null, ...about })).commits.slice(0, 3).map(({ title }) => title);
  expect((await titles({})).toSorted()).toEqual(['number 250', 'on the side', 'together']);
  expect(await titles({ branch: 'side' })).toEqual(['on the side', 'number 248', 'number 247']);
  expect(await titles({ branch: 'origin/main' })).toHaveLength(git('rev-list', 'origin/main').split('\n').length);
  git('switch', '-q', '--detach', 'HEAD~1');
  expect((await titles({}))[0]).toBe('number 250');

  // Nothing of what the window sends reaches git as an option, and old pages say when they are gone.
  expect(await problem(client.call(g, 'log', { ...one, after: '--output=x 1' }))).toContain('not a place');
  expect(await problem(client.call(g, 'log', { ...one, after: `${'a'.repeat(40)} 100` }))).toContain('not here any more');
  expect(await problem(client.call(g, 'log', { ...one, after: null, branch: '--all' }))).toContain('no branch');
});

test('a repository without commits has an empty list of them', async () => {
  const empty = join(home, 'empty');
  gitIn(home, 'init', '-q', empty);
  const { id } = firstOf(client, await openTrusted(client, empty));
  expect(await client.call(g, 'log', { repositoryId: id, after: null })).toEqual({ commits: [], next: null });
});
