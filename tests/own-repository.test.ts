import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { planPush, push, tellOwner } from '../src/engine/push.ts';
import { Store } from '../src/engine/store.ts';
import { eventually, folder, naming, online, openTrusted, stop } from './engine-client.ts';
import { accept, begin, changesNothing, copiesRoot, copy, filesIn, git, gitIn, home, inputs, keptHome, project, read, restart, result, results, settled, startReal, write, type Begun } from './worktree-client.ts';
import { GIT_COMMANDS, wholeOf } from './whole-of.ts';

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
  const begun = await begin(quietly(...GIT_COMMANDS.slice(0, 9)));
  await begun.say(quietly(...GIT_COMMANDS.slice(9)));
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

test('what counts in the folder of the user counts in the copy, and nothing in it leads back to that folder', async () => {
  // The general settings come last here, so they win for the name but not for what only the others have.
  writeFileSync(join(home, '.gitconfig'), `[includeIf "gitdir:${project}/"]\n\tpath = work.config\n[includeIf "hasconfig:remote.*.url:work/**"]\n\tpath = remote.config\n[user]\n\tname = Ada\n\temail = ada@example.com\n[init]\n\tdefaultBranch = main\n[url "ssh://git@work.example/"]\n\tinsteadOf = work/\n`);
  writeFileSync(join(home, 'work.config'), `[user]\n\temail = not@this.example\n\tsigningKey = ABC\n[core]\n\tsshCommand = ssh -i ~/.ssh/work\n\thooksPath = ${join(home, 'work-hooks')}\n[credential "https://work.example"]\n\thelper =\n\thelper = "!echo work"\n`);
  writeFileSync(join(home, 'remote.config'), '[tag]\n\tgpgSign = false\n');
  for (const [name, url] of Object.entries({ origin: 'work/garden.git', self: project, file: `file://${project}`, beside: '../remote.git' })) git('remote', 'add', name, url);
  write('.git/info/mine', 'mine.txt\n');
  git('config', 'core.excludesFile', '.git/info/mine');
  const ask = ['user.email', 'user.signingkey', 'core.sshcommand', 'core.hookspath', 'tag.gpgsign', 'remote.origin.url', 'remote.self.url', 'remote.file.url', 'remote.beside.url'];
  const begun = await begin(`${ask.map((name) => `git config ${name}`).join('; ')}; git remote get-url origin; git config --get-all credential.https://work.example.helper | tail -1; touch mine.txt`);
  expect(said(begun).trim().split('\n')).toEqual([
    'ada@example.com', 'ABC', 'ssh -i ~/.ssh/work', join(copy(begun).top, '.git/hooks'), 'false', 'work/garden.git', '.', '.', join(home, 'remote.git'), 'ssh://git@work.example/garden.git', '!echo work',
  ]);
  expect(results(begun)).toEqual([]); // The ignored file stays ignored.
});

test('hooks in git’s own folder are copied, also under another name, and the copy runs its own', async () => {
  git('config', 'core.hooksPath', '.git/team');
  write('.git/team/post-commit', '#!/bin/sh\necho ran > ran.txt\n');
  chmodSync(join(project, '.git/team/post-commit'), 0o755);
  const begun = await begin('git commit -q --allow-empty -m x; cat ran.txt; git config core.hooksPath');
  expect(said(begun)).toBe(`ran\n${join(copy(begun).top, '.git/hooks')}\n`);
});

test('to solve a conflict the copy has the newest commits of the user, on their branch and below the work', async () => {
  const begun = await begin('echo mine > a.txt');
  write('a.txt', 'theirs\n');
  git('commit', '-qam', 'theirs');
  expect(await accept(begun)).toMatchObject({ ok: false });
  await begun.client.ask('solveConflict', naming(result(begun)));
  await settled(begun.client, begun.chatId, 2);
  const { top } = copy(begun);
  expect([gitIn(top, 'rev-parse', 'main'), gitIn(top, 'rev-parse', 'HEAD')]).toEqual([git('rev-parse', 'main'), git('rev-parse', 'main')]);
});

test('after a push with the tool the user’s repository knows where the remote is, and nothing else of it changes', async () => {
  fillRepository();
  const begun = await begin('echo x > x.txt; git add x.txt; git commit -qm x');
  const { top, branch } = copy(begun);
  // Puffin pushes to no temporary folder, and this test lives in one.
  mkdirSync(join(home, 'tmp'));
  vi.stubEnv('TMPDIR', join(home, 'tmp'));
  const request = { branch: null, remote: null, force: false };
  const before = wholeOf(project);
  const plan = (await planPush(top, request))!;
  await push(plan, request, new AbortController().signal);
  await tellOwner(plan, project);
  const line = `refs/remotes/origin/${branch} ${gitIn(top, 'rev-parse', 'HEAD')}`;
  expect(git('for-each-ref', '--format=%(refname) %(objectname)')).toContain(line);
  expect({ ...wholeOf(project), refs: '' }).toEqual({ ...before, refs: '' });
  expect(wholeOf(project).refs!.split('\n').filter((one) => one !== line)).toEqual(before.refs!.split('\n'));
  git('update-ref', `refs/remotes/origin/${branch}`, 'main');
  await expect(tellOwner(plan, project)).resolves.toBeUndefined(); // Someone moved it meanwhile.
  git('remote', 'set-url', 'origin', join(home, 'other.git'));
  gitIn(home, 'init', '-q', '--bare', 'other.git');
  git('update-ref', '-d', `refs/remotes/origin/${branch}`);
  await tellOwner(plan, project);
  expect(git('for-each-ref', `refs/remotes/origin/${branch}`)).toBe('');
});

test('what the agent has on other branches, in tags and in its stash is kept: in a new copy, and after the chat is gone', async () => {
  git('branch', 'feature');
  const begun = await begin(quietly('git switch feature', 'echo x > x.txt', 'git add .', 'git commit -m x', 'git tag -a -m two v2', 'rm a.txt', 'git stash', 'rm b.txt', 'git stash', 'git switch -', 'git branch same main'));
  const lines = () => steps(begun).filter(({ title }) => title.startsWith('Keep commits'));
  expect(lines()).toMatchObject([{ title: 'Keep commits on feature in the copy', about: expect.stringContaining('Your own branch did not change') as unknown }]);
  const { kept, top } = copy(begun);
  expect(kept.map(({ name }) => name).sort()).toEqual(['feature', 'stash', 'stash 1', 'tag v2']);
  const look = () => [gitIn(top, 'log', '-1', '--format=%s', 'feature'), gitIn(top, 'cat-file', '-t', 'v2'), gitIn(top, 'stash', 'list', '--format=%H')];
  const before = look();
  rmSync(top, { recursive: true });
  await begun.say('echo y > y.txt');
  expect(look()).toEqual(before);
  expect(lines()).toHaveLength(1);
  await begun.say('git branch -qD feature; git tag -d v2 >/dev/null');
  expect(copy(begun).kept.map(({ name }) => name).sort()).toEqual(['stash', 'stash 1']);
  await begun.say('git switch -qc idea; git commit -q --allow-empty -m idea; git switch -q -');

  const { ref } = copy(begun).kept.find(({ name }) => name === 'idea')!;
  await begun.client.ask('removeChat', { chatId: begun.chatId });
  stop();
  const store = new Store(folder);
  store.removeChat({ ...store.chat(begun.chatId)!, removedAt: 1 });
  store.close();
  await startReal();
  expect(existsSync(top)).toBe(false);
  git('branch', 'mine-now', ref);
  expect(git('log', '-1', '--format=%s', 'mine-now')).toBe('idea');
});

test('a stop while the copy is made ends it at once, leaves nothing, and the next message makes it', async () => {
  for (let index = 0; index < 2000; index++) write(`many/${index % 60}/${index}.txt`, `${index}\n`);
  git('add', '.');
  git('commit', '-qm', 'many');
  const client = await online();
  const projectId = await openTrusted(client, project);
  const { chatId } = await client.ask('startChat', { projectId, agentId: 'fake', modelId: 'fake-large', effortId: 'high', text: 'echo first' });
  const top = join(copiesRoot, chatId.replaceAll('-', '').slice(0, 10), 'garden');
  while (!existsSync(join(top, 'many'))) await new Promise((done) => setTimeout(done, 2));
  await client.ask('stopTurn', { chatId });
  await settled(client, chatId, 1);
  expect(client.chat(chatId).turns[0]).toMatchObject({ state: 'stopped', stoppedBy: 'user' });
  expect(client.chat(chatId).items.filter(({ kind }) => kind === 'step')).toMatchObject([{ title: 'Make a copy to work in', state: 'stopped' }, { title: 'Your last message is not sent yet', state: 'done' }]);
  expect(existsSync(top)).toBe(false);
  expect(inputs).toEqual([]);
  await client.ask('sendMessage', { chatId, text: 'ls many/*/* | wc -l' });
  await settled(client, chatId, 2);
  expect(client.texts(chatId).at(-1)!.trim().split(/\s+/)).toEqual(['first', '2000']);
  await client.ask('sendMessage', { chatId, text: 'true' });
  await settled(client, chatId, 3);
  // The first message went along, once.
  expect(inputs.map(({ prompt }) => prompt)).toEqual(['echo first\n\nls many/*/* | wc -l', 'true']);
});

test('what is kept can become branches of the user, and none of theirs moves', async () => {
  git('branch', 'feature');
  const make = (name: string) => [`git switch -C ${name} main`, `git commit --allow-empty -m "on ${name}"`];
  const begun = await begin(quietly(...make('feature'), ...make('free'), ...make('zones/own'), 'git tag -a -m two v2', 'rm a.txt', 'git stash', 'git switch puffin/$(git branch --format="%(refname:lstrip=3)" --list "puffin/*")'));
  git('branch', 'zones'); // Beside this one there can be no zones/own.
  const before = git('rev-parse', 'feature', 'zones', 'main');
  const { kept } = await begun.client.ask('keepBranches', { chatId: begun.chatId });
  expect(kept.map(({ name, as }) => `${name}: ${as}`).sort()).toEqual(['feature: feature-2', 'free: free', 'stash: stash', 'tag v2: v2', 'zones/own: zones-own']);
  expect(git('rev-parse', 'feature', 'zones', 'main')).toBe(before);
  for (const [as, name] of [['feature-2', 'feature'], ['zones-own', 'zones/own'], ['refs/heads/v2', 'zones/own']]) expect(git('log', '-1', '--format=%s', as!, '--')).toContain(`on ${name}`);
  expect(git('status', '--porcelain')).toBe('');
  await eventually(() => expect(copy(begun).kept).toEqual([]));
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

test('a turn ends well while git packs the refs of the user, and after a crash between a ref and what the store says', async () => {
  const begun = await begin('echo one > one.txt');
  git('pack-refs', '--all');
  const lock = join(project, '.git/packed-refs.lock');
  writeFileSync(lock, ''); // Git holds it while it packs, and leaves it behind when it is killed.
  const packed = read('.git/packed-refs');
  await begun.say('echo two > two.txt');
  expect(filesIn(begun)).toEqual(['added one.txt', 'added two.txt']);
  expect(read('.git/packed-refs')).toBe(packed);
  rmSync(lock);
  const ref = `refs/puffin/checkpoints/ended-${begun.chatId}`;
  git('update-ref', ref, git('rev-parse', `${ref}~1`));
  await begun.say('echo three > three.txt');
  expect(filesIn(begun)).toEqual(['added one.txt', 'added three.txt', 'added two.txt']);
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
  expect(steps(begun).find(({ title }) => title === 'Set up the copy')!.about).toMatch(/^This changed b\.txt, list\.txt, lock\.json, made\.txt\. That stays in the copy\. Only a file that the agent changes too goes into the result/);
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
    // It holds the file open, as an editor or a server does, and writes just after Accept. During an Accept it would be refused.
    execFileSync('/bin/sh', ['-c', '(exec 3>>a.txt; echo > ../is-open; n=0; while [ ! -e ../is-accepted ] && [ $n -lt 600 ]; do n=$((n+1)); sleep 0.05; done; echo late >&3) >/dev/null 2>&1 &'], { cwd: project });
    // Opening it halfway would make a new file, and that is a change of the user.
    await eventually(() => expect(existsSync(join(home, 'is-open'))).toBe(true));
    expect(await accept(begun)).toEqual({ ok: true, value: {} });
    write('is-accepted', '', home);
    if (dies) {
      await eventually(() => expect(readdirSync(keptHome).map((name) => readFileSync(join(keptHome, name, 'was/old/a.txt'), 'utf8')).join('')).toMatch(/late$/m));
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
