import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { firstOf } from './engine-client.ts';
import { accept, begin, copy, filesIn, git, gitIn, home, inputs, problemOf, project, read, result, write } from './worktree-client.ts';

// What real projects have that a worktree does not bring along by itself, and what the user sees then.

const commitAll = (message = 'more', place = project) => {
  gitIn(place, 'add', '.');
  gitIn(place, 'commit', '-qm', message);
};
const steps = (begun: Awaited<ReturnType<typeof begin>>) => begun.client.chat(begun.chatId).items.flatMap((item) => (item.kind === 'step' ? [`${item.title}: ${item.state}`] : []));

test('without node_modules and .env the chat says what is missing, and with a setup and a list they are there', async () => {
  write('.env', 'KEY=1\n');
  write('config/local.json', '{}\n');
  write('.gitignore', '.env\nnode_modules/\nlocal.json\n');
  write('node_modules/left-pad/index.js', 'x\n');
  commitAll();
  const bare = await begin('ls -a');
  expect(copy(bare).missing).toEqual(['.env', 'node_modules/', 'config/local.json']);
  expect(inputs[0]!.about).toContain('not in your copy, because git ignores them: .env, node_modules/, config/local.json');
  const whole = await begin('cat .env; ls node_modules config', { setup: 'mkdir -p node_modules/made', copies: ['.env', 'config/local.json', 'gone.txt'] });
  expect(steps(whole)).toEqual(['Make a copy to work in: done', 'Set up the copy: done']);
  expect(whole.client.texts(whole.chatId).at(-1)).toBe('KEY=1\nconfig:\nlocal.json\n\nnode_modules:\nmade\n');
  expect(copy(whole).missing).toEqual(['node_modules/']);
  // The agent changes its own .env, not the one of the user.
  await whole.say('echo KEY=2 > .env; echo x > x.txt');
  expect(filesIn(whole)).toEqual(['added x.txt']);
  expect(read('.env')).toBe('KEY=1\n');
});

test('a setup that fails stops the turn and shows what it printed', async () => {
  const begun = await begin('echo x > x.txt', { setup: 'echo no such package; exit 3' });
  expect(problemOf(begun)).toMatchObject({ code: 'setup-failed', message: 'The setup command of garden did not work, so the agent did not start with it.' });
  expect(begun.client.chat(begun.chatId).items.findLast((item) => item.kind === 'step')).toMatchObject({ output: 'no such package\n', state: 'failed' });
  expect(inputs).toEqual([]);
  await begun.client.ask('updateRepository', { repositoryId: firstOf(begun.client).id, setup: null });
  await begun.say('echo y > y.txt');
  expect(filesIn(begun)).toEqual(['added x.txt', 'added y.txt']); // The first message was not lost.
});

test('tests run in the copy, and in the sandbox they cannot write outside it', async () => {
  const outside = join(home, 'outside.txt');
  const command = `cat x.txt; echo made > made.txt; echo x > "$TMPDIR/ok" && echo temporary; echo x > ${outside} || echo refused`;
  const begun = await begin('echo x > x.txt', { test: command, sandbox: true });
  expect(result(begun).repositories[0]!.tests).toMatchObject({ state: 'passed', output: expect.stringMatching(/^x\ntemporary\n[^]*refused\n$/) as unknown });
  expect(existsSync(outside)).toBe(false);
  await begun.client.ask('updateRepository', { repositoryId: firstOf(begun.client).id, sandbox: false, test: `echo x > ${outside}; exit 1` });
  await begun.say('echo y > y.txt');
  expect([result(begun).repositories[0]!.tests!.state, existsSync(outside)]).toEqual(['failed', true]);
  // What the tests wrote is not part of the result that was shown.
  await accept(begun);
  expect(git('show', '--name-only', '--format=').split('\n')).toEqual(expect.arrayContaining(['x.txt', 'y.txt']) as string[]);
});

test('a submodule is named as missing, and a change of it is left out of Accept and said', async () => {
  const lib = join(home, 'lib');
  mkdirSync(lib);
  gitIn(lib, 'init', '-q');
  write('lib.txt', '1\n', lib);
  commitAll('one', lib);
  git('-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', lib, 'vendor/lib');
  commitAll();
  const before = git('rev-parse', 'HEAD:vendor/lib');
  const begun = await begin('ls vendor/lib; echo x > x.txt');
  expect(copy(begun).missing).toEqual(['vendor/lib/']);
  expect([filesIn(begun), result(begun).repositories[0]!.gaps]).toEqual([['added x.txt'], []]);
  await begun.say(`rmdir vendor/lib; git clone -q ${lib} vendor/lib; cd vendor/lib; echo 2 > lib.txt; git commit -qam two`);
  expect([filesIn(begun), result(begun).repositories[0]!.gaps]).toEqual([['added x.txt'], ['submodules']]);
  expect(await accept(begun)).toMatchObject({ ok: true });
  expect([git('rev-parse', 'HEAD:vendor/lib'), git('status', '--porcelain'), read('vendor/lib/lib.txt')]).toEqual([before, '', '1\n']);
});

test('hooks of the user on a commit do not run, and the result says which', async () => {
  for (const name of ['pre-commit', 'commit-msg']) {
    write(`.git/hooks/${name}`, `#!/bin/sh\ntouch ${home}/${name}-ran\nexit 1\n`);
    chmodSync(join(project, '.git/hooks', name), 0o755);
  }
  const begun = await begin('echo x > x.txt');
  expect(result(begun).repositories[0]!.skippedHooks).toEqual(['pre-commit', 'commit-msg']);
  expect(await accept(begun)).toMatchObject({ ok: true });
  expect(['pre-commit', 'commit-msg'].filter((name) => existsSync(join(home, `${name}-ran`)))).toEqual([]);
});

test('who signs commits gets a signed one, and when that fails nothing changes', async () => {
  const key = join(home, 'key');
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key]);
  writeFileSync(join(home, 'allowed'), `ada@example.com ${readFileSync(`${key}.pub`, 'utf8')}`);
  const settings = `[commit]\n\tgpgsign = true\n[gpg]\n\tformat = ssh\n[gpg "ssh"]\n\tallowedSignersFile = ${home}/allowed\n[user]\n\tsigningkey = ${key}\n`;
  writeFileSync(join(home, '.gitconfig'), settings, { flag: 'a' });
  // A program that the repository names is never started.
  git('config', 'gpg.ssh.program', `${home}/trap`);
  write('trap', `#!/bin/sh\ntouch ${home}/trapped\nexit 1\n`, home);
  chmodSync(join(home, 'trap'), 0o755);
  const begun = await begin('echo x > x.txt');
  expect(await accept(begun)).toMatchObject({ ok: true });
  git('config', '--unset', 'gpg.ssh.program');
  expect(git('log', '-1', '--format=%G? %GS')).toBe('G ada@example.com');
  expect(existsSync(join(home, 'trapped'))).toBe(false);

  await begun.say('echo y > y.txt');
  writeFileSync(key, 'not a key');
  const before = [git('rev-parse', 'main'), git('status', '--porcelain')];
  expect(await accept(begun)).toMatchObject({ ok: false, problem: { code: 'cannot-accept', message: 'You sign your commits, and git could not sign this one. Nothing was changed.' } });
  expect([git('rev-parse', 'main'), git('status', '--porcelain')]).toEqual(before);
});

test('without a name for commits, Accept says how to set one', async () => {
  const begun = await begin('echo x > x.txt');
  writeFileSync(join(home, '.gitconfig'), '');
  expect(await accept(begun)).toMatchObject({ ok: false, problem: { message: expect.stringContaining('Git does not know who you are') as unknown, fix: expect.stringContaining('git config --global user.name') as unknown } });
  expect(existsSync(join(project, 'x.txt'))).toBe(false);
});

test('a project that is a folder in a larger repository works in that folder', async () => {
  write('web/app/page.txt', 'page\n');
  write('web/app/.gitignore', 'local\n');
  write('web/app/local', 'mine\n');
  commitAll();
  const begun = await begin('pwd; echo x > x.txt; echo up > ../../top.txt', {}, join(project, 'web/app'));
  const { folder: place, top, missing } = copy(begun);
  expect([place, missing]).toEqual([join(top, 'web/app'), ['local']]);
  expect(begun.client.texts(begun.chatId).at(-1)).toBe(`${place}\n`);
  // Seen from the folder of the project, also outside it.
  expect(filesIn(begun)?.sort()).toEqual(['added ../../top.txt', 'added x.txt']);
  const { repositoryId } = result(begun).repositories[0]!;
  const { chatId, turnId, id: itemId } = result(begun);
  expect(await begun.client.ask('loadDiff', { chatId, turnId, itemId, repositoryId, path: '../../top.txt' })).toMatchObject({ before: null, after: 'up\n' });
  expect(await accept(begun)).toMatchObject({ ok: true });
  expect([read('web/app/x.txt'), read('top.txt'), read('web/app/local')]).toEqual(['x\n', 'up\n', 'mine\n']);
});

test('a branch that is open elsewhere, a user on another branch, and a user on none', async () => {
  const begun = await begin('echo x > x.txt');
  git('switch', '-qc', 'other');
  write('b.txt', 'mine\n');
  expect(await accept(begun)).toMatchObject({ ok: true });
  expect([git('log', '-1', '--format=%s', 'main'), existsSync(join(project, 'x.txt')), git('status', '--porcelain')]).toEqual(['echo x > x.txt', false, ' M b.txt']);
  // Now in a worktree that the user made.
  const second = join(home, 'second');
  git('worktree', 'add', '-q', second, 'main');
  await begun.say('echo y > y.txt');
  expect(await accept(begun)).toMatchObject({ ok: true });
  expect([read('y.txt', second), gitIn(second, 'status', '--porcelain')]).toEqual(['y\n', '']);

  git('checkout', '-q', '--detach');
  const loose = await begin('echo z > z.txt');
  expect(copy(loose).target).toBeNull();
  expect(await accept(loose)).toMatchObject({ ok: false, problem: { message: expect.stringContaining('Your folder is on no branch') as unknown } });
  git('switch', '-qc', 'named');
  expect(await accept(loose)).toMatchObject({ ok: true });
  expect([read('z.txt'), git('status', '--porcelain')]).toEqual(['z\n', ' M b.txt']);
});

test('a folder without a commit or without git works in the folder itself', async () => {
  const fresh = join(home, 'fresh');
  mkdirSync(fresh);
  const plain = await begin('echo x > x.txt', {}, fresh);
  expect(plain.client.chat(plain.chatId).chat.worksInFolder).toBe(true);
  expect(existsSync(join(fresh, 'x.txt'))).toBe(true);
  gitIn(fresh, 'init', '-q');
  const uncommitted = await begin('echo y > y.txt', {}, fresh);
  expect(uncommitted.client.chat(uncommitted.chatId).chat.worksInFolder).toBe(true);
  commitAll('first', fresh);
  const copied = await begin('echo z > z.txt', {}, fresh);
  expect(copied.client.chat(copied.chatId).chat.worksInFolder).toBe(false);
  expect(existsSync(join(fresh, 'z.txt'))).toBe(false);
});

test('git settings and hooks that the agent makes in its copy start no program', async () => {
  const trap = `touch ${home}/trapped`;
  const begun = await begin(
    [
      `git config filter.x.clean '${trap}; cat'`,
      `git config filter.x.smudge '${trap}; cat'`,
      `git config core.fsmonitor '${trap}'`,
      `git config hook.a.command '${trap}'`,
      'git config hook.a.event reference-transaction',
      // Also in the settings of the user, which count where Puffin leaves out those of the repository.
      `git config --global hook.b.command '${trap}'`,
      'git config --global hook.b.event post-index-change',
      `printf '#!/bin/sh\\n${trap}\\n' | tee "$(git rev-parse --git-common-dir)/hooks/reference-transaction" "$(git rev-parse --git-common-dir)/hooks/post-index-change" "$(git rev-parse --git-common-dir)/hooks/post-checkout"`,
      'chmod +x "$(git rev-parse --git-common-dir)"/hooks/reference-transaction "$(git rev-parse --git-common-dir)"/hooks/post-*',
      "echo '* filter=x' > .gitattributes",
      `rm -f ${home}/trapped`,
      'echo x > x.txt',
    ].join('; '),
    { test: 'true' },
  );
  expect(existsSync(join(home, 'trapped'))).toBe(false);
  expect(await accept(begun)).toMatchObject({ ok: true });
  await begun.say('echo y > y.txt');
  await begun.client.ask('throwAwayResult', { chatId: begun.chatId, turnId: result(begun).turnId, itemId: result(begun).id });
  const other = await begin('echo z > z.txt');
  expect(await accept(other)).toMatchObject({ ok: true });
  expect(existsSync(join(home, 'trapped'))).toBe(false);
});

const hasLfs = spawnSync('git-lfs', ['version']).status === 0;
test.skipIf(!hasLfs)('large files (LFS) are whole in the copy, and arrive whole with Accept', async () => {
  git('lfs', 'install', '--local');
  write('.gitattributes', '*.bin filter=lfs diff=lfs merge=lfs -text\n');
  write('big.bin', 'large '.repeat(1000));
  write('other.bin', 'other '.repeat(1000));
  commitAll();
  expect(git('show', 'HEAD:big.bin')).toMatch(/^version https:\/\/git-lfs/);
  write('other.bin', 'mine');
  const begun = await begin('head -c 11 big.bin; printf "larger %.0s" $(seq 2000) > big.bin; printf new > new.bin');
  expect(begun.client.texts(begun.chatId).at(-1)).toBe('large large');
  expect(filesIn(begun)).toEqual(['changed big.bin', 'added new.bin']);
  const { chatId, turnId, id: itemId, repositories } = result(begun);
  expect(await begun.client.ask('loadDiff', { chatId, turnId, itemId, repositoryId: repositories[0]!.repositoryId, path: 'big.bin' })).toMatchObject({ omitted: 'binary' });
  expect(await accept(begun)).toMatchObject({ ok: true });
  expect([read('big.bin').length, read('new.bin'), read('other.bin')]).toEqual([14_000, 'new', 'mine']);
  expect(git('show', 'HEAD:big.bin')).toMatch(/^version https:\/\/git-lfs/);
  expect(git('status', '--porcelain')).toBe(' M other.bin');
});
