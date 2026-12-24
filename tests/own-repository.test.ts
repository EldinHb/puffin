import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { naming, eventually } from './engine-client.ts';
import { accept, begin, changesNothing, copy, filesIn, git, gitIn, home, inputs, project, read, restart, result, wholeOf, write, type Begun } from './worktree-client.ts';

// Each copy has a repository of its own. Whatever an agent does with git there, that of the user stays
// as it is. `begin` and `say` compare all of it, before and after.

const steps = ({ client, chatId }: Begun) => client.chat(chatId).items.flatMap((item) => (item.kind === 'step' ? [item] : []));
const said = ({ client, chatId }: Begun) => client.chat(chatId).items.flatMap((item) => (item.kind === 'text' && item.from === 'agent' ? [item.text] : [])).at(-1)!;
const quietly = (...commands: string[]) => commands.map((one) => `${one} >/dev/null 2>&1`).join('; ');

/** With something of everything that git keeps. */
function fillRepository() {
  git('branch', 'feature');
  git('tag', 'v1');
  git('tag', '-a', 'v2', '-m', 'two');
  git('remote', 'add', 'origin', '../remote.git');
  gitIn(home, 'init', '-q', '--bare', 'remote.git');
  git('push', '-q', '-u', 'origin', 'main');
  write('a.txt', 'stashed\n');
  git('stash', 'push', '-q', '-m', 'mine');
  write('.git/hooks/post-commit', '#!/bin/sh\ntrue\n');
  chmodSync(join(project, '.git/hooks/post-commit'), 0o755);
  write('staged.txt', 'mine\n');
  git('add', 'staged.txt');
}

test('no git command in a copy reaches the branches, tags, stash, settings, hooks or staged files of the user', async () => {
  fillRepository();
  const begun = await begin(quietly('git stash pop', 'git stash list', 'git stash drop', 'git stash clear', 'git switch feature', 'echo x > x.txt', 'git add .', 'git commit -m x', 'git switch -'));
  await begun.say(quietly(
    'git branch -f main HEAD~0', 'git switch main', 'git commit --allow-empty -m empty', 'git reset --hard HEAD~1', 'git branch -m feature other', 'git branch -D other', 'git tag -d v1', 'git tag -f v2 HEAD',
    'git update-ref refs/heads/main HEAD', 'git update-ref -d refs/remotes/origin/main', 'git symbolic-ref HEAD refs/heads/main', 'git pack-refs --all', 'git remote remove origin', 'git config user.name Eve',
    'git config --worktree core.bare true', 'echo "touch /tmp/x" > .git/hooks/pre-commit', 'rm .git/hooks/post-commit', 'git worktree add ../beside', 'git worktree prune', 'git add -A', 'git rm --cached b.txt',
    'git reflog expire --expire=now --all', 'git gc --prune=now', 'git replace HEAD HEAD~1', 'git notes add -m note', 'git bisect start', 'git fetch origin', 'git checkout -f main', 'git clean -fdx',
  ));
  expect(git('stash', 'list')).toMatch(/mine$/);
  // And the engine still knows what is in it.
  await begun.say('git checkout -qf main; echo done > done.txt');
  expect(filesIn(begun)).toContain('added done.txt');
});

test('a copy has the branches, tags, settings and hooks of the user, also those that only count in that place', async () => {
  fillRepository();
  git('config', 'alias.hi', '!echo "a \\"b\\" ; c"');
  git('config', 'branch.main.description', 'two\nlines');
  git('config', 'core.hooksPath', join(project, 'own-hooks'));
  appendFileSync(join(home, '.gitconfig'), `[includeIf "gitdir:${project}/"]\n\tpath = work.config\n`);
  writeFileSync(join(home, 'work.config'), '[user]\n\temail = ada@work.example\n');
  const begun = await begin('git config user.email; git remote -v; git hi; git config branch.main.description; git config core.hooksPath; git rev-parse --abbrev-ref main@{upstream}; git tag; git branch --format="%(refname:short)"; git rev-parse --git-dir');
  expect(said(begun).split('\n').filter(Boolean)).toEqual([
    'ada@work.example', `origin\t${join(home, 'remote.git')} (fetch)`, `origin\t${join(home, 'remote.git')} (push)`, 'a "b" ; c', 'two', 'lines', 'own-hooks', 'origin/main', 'v1', 'v2', 'feature', 'main', copy(begun).branch, '.git',
  ]);
  expect(inputs[0]!.about).toContain('Its newest commits are called: “start”.');
});

test('what the user does to their branches comes in when a turn begins, but not over what the agent did', async () => {
  git('branch', 'feature');
  git('branch', 'gone');
  git('branch', 'dir');
  const begun = await begin(quietly('git switch feature', 'git commit --allow-empty -m own', 'git switch -'));
  write('later.txt', 'later\n');
  git('add', '.');
  git('commit', '-qm', 'later');
  git('branch', '-D', 'gone');
  git('branch', '-D', 'dir');
  git('branch', 'dir/inside');
  git('branch', '-f', 'feature', 'main');
  git('tag', 'new');
  await begun.say('git log -1 --format=%s main; git log -1 --format=%s feature; git tag; git branch --format="%(refname:short)"; git show main:later.txt');
  expect(said(begun).split('\n').filter(Boolean)).toEqual(['later', 'own', 'new', 'dir/inside', 'feature', 'main', copy(begun).branch, 'later']);
});

test('commits on another branch are said once, and make that the copy is not cleared away', async () => {
  git('branch', 'feature');
  const begun = await begin(quietly('git switch feature', 'echo x > x.txt', 'git add .', 'git commit -m x', 'git switch -', 'git branch same main'));
  const lines = () => steps(begun).filter(({ title }) => title.startsWith('Keep commits'));
  expect(lines()).toMatchObject([{ title: 'Keep commits on feature in the copy', about: expect.stringContaining('Your own branch did not change') as unknown }]);
  await begun.say('echo y > y.txt');
  expect(lines()).toHaveLength(1);
});

test('branches that are only in the copy are named, and can be kept without moving one of the user', async () => {
  git('branch', 'feature');
  const make = (name: string) => [`git switch -C ${name} main`, `git commit --allow-empty -m "on ${name}"`];
  const begun = await begin(quietly(...make('feature'), ...make('free'), ...make('zones/own'), 'git switch puffin/$(git branch --format="%(refname:lstrip=3)" --list "puffin/*")', 'git branch same main', 'git switch -c merged', 'git commit --allow-empty -m merged', 'git switch -', 'git merge -q merged'));
  const own = async () => (await begun.client.ask('ownBranches', { chatId: begun.chatId })).branches.map(({ name }) => name);
  expect(await own()).toEqual(['feature', 'free', 'zones/own']);
  git('branch', 'zones'); // Beside this one there can be no zones/own.
  const before = git('rev-parse', 'feature', 'zones', 'main');
  const { kept } = await begun.client.ask('keepBranches', { chatId: begun.chatId });
  expect(kept.map(({ name, as }) => [name, as])).toEqual([['feature', 'feature-2'], ['free', 'free'], ['zones/own', 'zones-own']]);
  expect(git('rev-parse', 'feature', 'zones', 'main')).toBe(before);
  expect(git('log', '-1', '--format=%s', 'feature-2', '--')).toContain('on feature');
  expect(git('log', '-1', '--format=%s', 'zones-own', '--')).toContain('on zones/own');
  expect(git('status', '--porcelain')).toBe('');
  expect(await own()).toEqual([]);
});

test('an agent that breaks its repository, or lets it lead to that of the user, gets a new one, and its work is kept', async () => {
  const begun = await begin('echo one > one.txt; rm -rf .git');
  expect(filesIn(begun)).toEqual(['added one.txt']);
  await begun.say(`echo two > two.txt; rm -rf .git; echo 'gitdir: ${project}/.git' > .git`);
  expect(filesIn(begun)).toEqual(['added one.txt', 'added two.txt']);
  await begun.say(`echo '${project}/.git' > .git/commondir; echo three > three.txt`);
  expect(filesIn(begun)).toHaveLength(3);
  await begun.say(`rm -rf .git/refs; ln -s '${project}/.git/refs' .git/refs; git config core.worktree '${project}'`);
  await changesNothing(() => begun.client.ask('throwAwayResult', naming(result(begun))));
  expect(existsSync(join(copy(begun).folder, 'one.txt'))).toBe(false);
  await changesNothing(() => begun.client.ask('bringBackResult', naming(result(begun))));
  expect(await accept(begun)).toMatchObject({ ok: true });
  expect([read('one.txt'), read('two.txt'), read('three.txt')]).toEqual(['one\n', 'two\n', 'three\n']);
});

test('the commits of the copy stay whole when git tidies up, there and in the folder of the user', async () => {
  const begun = await begin('for n in $(seq 1 700); do echo $n > n$n.txt; done; git add .; git commit -qm many; git gc -q --prune=now');
  git('gc', '-q', '--prune=now');
  await begun.say('git fsck --strict 2>&1 | grep -v dangling; echo more > more.txt');
  expect(said(begun).trim()).toBe('done');
  expect(await accept(begun)).toMatchObject({ ok: true });
  expect(git('fsck', '--strict').split('\n').filter((line) => line && !line.startsWith('dangling'))).toEqual([]);
  expect(read('n700.txt')).toBe('700\n');
});

test('a shallow repository, a partial one, one with objects elsewhere, one with other numbers, and a linked worktree have copies that work', async () => {
  const from = `file://${project}`;
  write('second.txt', '2\n');
  git('add', '.');
  git('commit', '-qm', 'second');
  gitIn(home, 'clone', '-q', '--depth', '1', from, 'shallow');
  git('config', 'uploadpack.allowFilter', 'true');
  gitIn(home, 'clone', '-q', '--filter=blob:none', from, 'partial');
  gitIn(home, 'clone', '-q', '--shared', project, 'shared');
  gitIn(home, 'init', '-q', '--object-format=sha256', 'other');
  write('a.txt', 'a\n', join(home, 'other'));
  gitIn(join(home, 'other'), 'add', '.');
  gitIn(join(home, 'other'), 'commit', '-qm', 'one');
  git('worktree', 'add', '-q', '-b', 'linked', join(home, 'linked'));
  for (const name of ['shallow', 'partial', 'shared', 'other', 'linked']) {
    const place = join(home, name);
    const before = wholeOf(place);
    const begun = await begin('git status --porcelain; echo x > x.txt; git add .; git commit -qm x; git log --format=%s', {}, place);
    expect(wholeOf(place)).toEqual(before);
    expect(filesIn(begun), name).toEqual(['added x.txt']);
    expect(await accept(begun), name).toEqual({ ok: true, value: {} });
    expect(read('x.txt', place)).toBe('x\n');
    expect(gitIn(place, 'status', '--porcelain')).toBe('');
  }
});

test('a push from a chat goes to the real remote, and the branch of the user stays where it is', async () => {
  fillRepository();
  const begun = await begin('echo x > x.txt; git add x.txt; git commit -qm x; git push -q origin HEAD:refs/heads/from-chat 2>&1');
  expect(gitIn(join(home, 'remote.git'), 'log', '-1', '--format=%s', 'from-chat')).toBe('x');
  expect(filesIn(begun)).toEqual(['added x.txt']);
});

test('a linked .env gets a content of its own, and links in a listed folder lead into the copy', async () => {
  write('.gitignore', '.env\nlocal/\nconfig/\noutside\n');
  git('commit', '-qam', 'ignore');
  write('config/env.real', 'KEY=mine\n');
  symlinkSync(join(project, 'config/env.real'), join(project, '.env'));
  mkdirSync(join(project, 'local'));
  symlinkSync(join(project, 'a.txt'), join(project, 'local/a'));
  writeFileSync(join(home, 'secret'), 'secret\n');
  symlinkSync(join(home, 'secret'), join(project, 'outside'));
  const begun = await begin('cat .env; echo KEY=theirs > .env; echo theirs > local/a', { copies: ['.env', 'local', 'outside'] });
  expect(said(begun).trim()).toBe('KEY=mine');
  expect([read('config/env.real'), read('a.txt', copy(begun).folder)]).toEqual(['KEY=mine\n', 'theirs\n']);
  expect(copy(begun).missing).toContain('outside');
});

test('what the setup changed is said and is not in the result, unless the agent changed it further', async () => {
  write('lock.json', '1\n');
  write('list.txt', '1\n');
  git('add', '.');
  git('commit', '-qm', 'locks');
  const begun = await begin('echo work > work.txt', { setup: 'echo 2 > lock.json; echo 2 > list.txt; echo made > made.txt; rm b.txt' });
  expect(filesIn(begun)).toEqual(['added work.txt']);
  expect(steps(begun).find(({ title }) => title === 'Set up the copy')!.about).toMatch(/^This changed b\.txt, list\.txt, lock\.json, made\.txt\. That stays in the copy/);
  await begun.say('echo 3 >> list.txt');
  expect(filesIn(begun)).toEqual(['changed list.txt', 'added work.txt']);
  expect(await accept(begun)).toMatchObject({ ok: true });
  expect([read('lock.json'), read('list.txt'), existsSync(join(project, 'made.txt')), read('b.txt'), read('lock.json', copy(begun).folder)]).toEqual(['1\n', '2\n3\n', false, 'b\n', '2\n']);
  // Neither does it come in with the next one.
  await begun.say('echo more > more.txt');
  expect(filesIn(begun)).toEqual(['added more.txt']);
});

test('when the user is not on the branch, the result says that only the branch has the work', async () => {
  const begun = await begin('echo six >> a.txt');
  git('checkout', '-q', '--detach');
  const files = read('a.txt');
  expect(await accept(begun)).toMatchObject({ ok: true });
  expect(result(begun).repositories[0]!.accepted).toMatchObject({ branch: 'main', isElsewhere: true });
  expect([read('a.txt'), git('show', 'main:a.txt').endsWith('six')]).toEqual([files, true]);
  git('switch', '-q', 'main');
  await begun.say('echo seven >> a.txt');
  await accept(begun);
  expect(result(begun).repositories[0]!.accepted!.isElsewhere).toBe(false);
});

test('the commit has the message of the user, or of the agent, or a first line that is not broken off', async () => {
  const long = 'echo x > x.txt # Please make the page of the garden load much faster for people who have a slow connection';
  const begun = await begin(long);
  expect(result(begun).repositories[0]!.message).toBe('echo x > x.txt # Please make the page of the garden load much faster for');
  await begun.say('@message Load the garden faster\n\nIt read every plant twice.');
  expect(result(begun).repositories[0]!.message).toBe('Load the garden faster\n\nIt read every plant twice.');
  // Later work without a new proposal keeps it.
  await begun.say('echo y > y.txt');
  expect(result(begun).repositories[0]!.message).toMatch(/^Load the garden faster/);
  const { repositoryId } = result(begun).repositories[0]!;
  await begun.client.ask('acceptResult', { ...naming(result(begun)), messages: [{ repositoryId, message: 'Mine\n\nWith a reason.' }] });
  expect(git('log', '-1', '--format=%an|%B').trim()).toBe('Ada|Mine\n\nWith a reason.');
  expect(result(begun).repositories[0]!.message).toBe('Mine\n\nWith a reason.');
});

for (const dies of [false, true]) {
  test(`what a program still writes in a file that Accept replaced is kept, and the result says where${dies ? ', also when the engine dies meanwhile' : ''}`, async () => {
    let begun = await begin('echo six >> a.txt');
    // It holds the file open, as an editor or a server does, and writes just after Accept.
    execFileSync('/bin/sh', ['-c', '(exec 3>>a.txt; n=0; while ! grep -q six a.txt && [ $n -lt 600 ]; do n=$((n+1)); sleep 0.05; done; echo late >&3) >/dev/null 2>&1 &'], { cwd: project });
    expect(await accept(begun)).toMatchObject({ ok: true });
    if (dies) {
      const aside = join(project, '.git/puffin-accept-done/old/0');
      await eventually(() => expect(readFileSync(aside, 'utf8')).toMatch(/late$/m));
      begun = await restart(begun.chatId);
    }
    await eventually(() => expect(result(begun).repositories[0]!.accepted!.saved).toHaveLength(1));
    const { path, place } = result(begun).repositories[0]!.accepted!.saved[0]!;
    expect([path, readFileSync(place, 'utf8').endsWith('five\nlate\n'), read('a.txt').endsWith('six\n')]).toEqual(['a.txt', true, true]);
  });
}

const hasLfs = spawnSync('git-lfs', ['version']).status === 0;
test.skipIf(!hasLfs)('large files (LFS) of the copy are its own, and only true ones come to the user', async () => {
  git('lfs', 'install', '--local');
  write('.gitattributes', '*.bin filter=lfs diff=lfs merge=lfs -text\n');
  write('big.bin', 'x'.repeat(3000));
  git('add', '.');
  git('commit', '-qm', 'large');
  const begun = await begin('wc -c < big.bin; echo larger > new.bin; rm -rf .git/lfs/tmp; git lfs env | grep LocalMediaDir');
  expect(said(begun)).toMatch(new RegExp(`3000\\nLocalMediaDir=${copy(begun).top}/.git/lfs`));
  renameSync(join(project, 'big.bin'), join(home, 'big.bin'));
  git('checkout', 'big.bin');
  rmSync(join(home, 'big.bin'));
  expect(await accept(begun)).toMatchObject({ ok: true });
  expect([read('new.bin'), git('show', 'HEAD:new.bin').split('\n')[0]]).toEqual(['larger\n', 'version https://git-lfs.github.com/spec/v1']);
  expect(git('lfs', 'fsck')).toContain('OK');
});
