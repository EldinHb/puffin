import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { checkTake, doTake, undoing } from '../src/engine/take.ts';
import { all, commits, folder, git, gitIn, MINE, problemOf, room, setFolder, take, write } from './take-project.ts';

// Accept in the user's own folder, with real git. Whatever happens, what the user was working on stays
// the same byte for byte, and the folder is as it was before, or has all of the work.

test('all kinds of changes arrive, and what the user was doing stays as it was', async () => {
  const before = all();
  await checkTake(take());
  expect(all()).toEqual(before); // Looking changes nothing.
  await doTake(take());
  const after = all();
  expect(git('rev-parse', 'main')).toBe(commits.to);
  for (const name of MINE) expect(after.files[name], name).toBe(before.files[name]);
  expect(after.files).toMatchObject({
    'changed.txt': '755 the work\n',
    'becomes-folder/inside.txt': '644 now a folder\n',
    'becomes-file': '644 now a file\n',
    'becomes-link.txt': 'link changed.txt',
  });
  for (const gone of ['deep/', 'mine-deleted.txt']) expect(after.files).not.toHaveProperty(gone);
  // Git sees exactly the changes of the user, and nothing else.
  const own = (status: string) => status.split('\n').filter((line) => !line.startsWith('# branch.oid'));
  expect(own(after.status)).toEqual(own(before.status));
  expect(after.left).toEqual([]);
  // And all the way back.
  await doTake(undoing(take()));
  expect(all()).toEqual(before);
});

// ---- What Accept refuses. Nothing changes then. ----

const refusals: Record<string, { make: () => void; says: RegExp; names?: string[] }> = {
  'a file of the work that the user is changing': { make: () => write('changed.txt', 'mine\n'), says: /You are changing changed\.txt yourself/, names: ['changed.txt'] },
  'a change that is only staged': {
    make: () => {
      write('changed.txt', 'mine\n');
      git('add', 'changed.txt');
      write('changed.txt', 'changed.txt\n');
    },
    says: /You are changing changed\.txt yourself/,
  },
  'only the rights of a file': { make: () => chmodSync(join(folder, 'becomes-folder'), 0o755), says: /You are changing becomes-folder yourself/ },
  'a file that the user deleted': { make: () => rmSync(join(folder, 'changed.txt')), says: /changed\.txt/ },
  'a change in a file that goes away': { make: () => write('deep/in/deleted.txt', 'mine\n'), says: /You are changing deep\/in\/deleted\.txt yourself/ },
  'a new file of the user in the place of a new one': { make: () => write('new/ünïcode and\n.txt', 'mine\n'), says: /which git does not have there/ },
  'an ignored file in a folder that becomes a file': {
    make: () => {
      write('.git/info/exclude', 'local.txt\n');
      write('becomes-file/local.txt', 'mine\n');
    },
    says: /becomes-file\/local\.txt/,
    names: ['becomes-file/local.txt'],
  },
  'a folder of the user that is a link to another place': {
    make: () => {
      write('../elsewhere/x', 'x');
      symlinkSync('../elsewhere', join(folder, 'new'));
    },
    says: /\bnew\b/,
    names: ['new'],
  },
  'a change that git was told not to look at': {
    make: () => {
      git('update-index', '--assume-unchanged', 'changed.txt');
      write('changed.txt', 'mine\n');
    },
    says: /You are changing changed\.txt yourself/,
  },
  'another git command at work': { make: () => write('.git/index.lock', ''), says: /Another git command is busy/ },
  'a merge': { make: () => write('.git/MERGE_HEAD', `${commits.from}\n`), says: /in the middle of a merge/ },
  'a rebase': {
    make: () => {
      write('.git/rebase-merge/head-name', 'refs/heads/main\n');
      git('checkout', '-q', '--detach');
    },
    says: /in the middle of a rebase of main/,
  },
  'a branch that is gone': {
    make: () => {
      git('switch', '-qc', 'other');
      git('branch', '-D', 'main');
    },
    says: /The branch main is not there any more/,
  },
  'a commit on the branch meanwhile': { make: () => git('commit', '-qm', 'mine'), says: /main just got another commit/ },
};

for (const [what, { make, says, names }] of Object.entries(refusals)) {
  test(`it refuses ${what}, and changes nothing`, async () => {
    make();
    const before = all();
    const index = readFileSync(join(folder, '.git/index'));
    for (const work of [checkTake, doTake]) {
      const problem = await problemOf(work(take()));
      expect(problem?.message).toMatch(says);
      expect(problem?.message).toContain('Nothing was changed.');
      expect(problem?.problem.fix).toBeTruthy();
      if (names) expect(problem?.paths).toEqual(names);
    }
    expect(all()).toEqual(before);
    expect(readFileSync(join(folder, '.git/index')).equals(index) || what === 'another git command at work').toBe(true);
    rmSync(join(room, 'elsewhere'), { recursive: true, force: true });
  });
}

test('a branch that is open nowhere only moves, and one in another worktree changes there', async () => {
  git('stash', '-qu');
  git('switch', '-qc', 'other');
  git('stash', 'pop', '-q');
  const before = all();
  await doTake(take());
  expect(git('rev-parse', 'main')).toBe(commits.to);
  expect(all()).toEqual(before);
  await doTake(undoing(take()));
  const second = join(room, 'second');
  git('worktree', 'add', '-q', second, 'main');
  writeFileSync(join(second, 'mine-staged.txt'), 'mine\n');
  await doTake(take());
  expect(all()).toEqual(before);
  expect(gitIn(second)('status', '--porcelain')).toBe(' M mine-staged.txt');
  expect(readFileSync(join(second, 'changed.txt'), 'utf8')).toBe('the work\n');
  rmSync(second, { recursive: true });
});

test('what someone committed on top is not touched by finishing or undoing', async () => {
  await doTake(take());
  git('commit', '-qm', 'more of mine');
  const before = all();
  await doTake(take());
  expect(all()).toEqual(before);
  expect((await problemOf(doTake(undoing(take()))))?.message).toMatch(/just got another commit/);
  expect(all()).toEqual(before);
});

test('line ends, a sparse checkout, a split index and capitals are as git would have them', async () => {
  const make = (name: string, prepare: () => void, change: () => void) => {
    setFolder(join(room, name));
    mkdirSync(folder);
    git('init', '-qb', 'main');
    prepare();
    git('add', '.');
    git('commit', '-qm', 'start');
    const from = git('rev-parse', 'HEAD');
    change();
    git('add', '-A');
    git('commit', '-qm', 'work');
    const to = git('rev-parse', 'HEAD');
    git('reset', '-q', '--hard', from);
    return { from, to };
  };
  // Line ends as this user has them, by a setting of the repository.
  let made = make('ends', () => { git('config', 'core.autocrlf', 'true'); write('a.txt', 'one\r\n'); }, () => write('a.txt', 'one\r\ntwo\r\n'));
  await doTake(take(made));
  expect(readFileSync(join(folder, 'a.txt'), 'utf8')).toBe('one\r\ntwo\r\n');
  expect(git('status', '--porcelain')).toBe('');

  made = make('sparse', () => { write('in/a.txt', 'a\n'); write('out/b.txt', 'b\n'); }, () => { write('in/a.txt', 'A\n'); write('out/b.txt', 'B\n'); write('out/new.txt', 'new\n'); });
  git('sparse-checkout', 'set', 'in');
  expect(existsSync(join(folder, 'out/b.txt'))).toBe(false);
  await doTake(take(made));
  expect(readFileSync(join(folder, 'in/a.txt'), 'utf8')).toBe('A\n');
  expect(existsSync(join(folder, 'out/b.txt'))).toBe(false);
  expect(git('diff', 'HEAD', '--', 'in')).toBe('');
  // Also a new file does not come on the disk there, as with git, and git does not see that as a deletion.
  expect(existsSync(join(folder, 'out'))).toBe(false);
  expect([git('ls-files', '-t', 'out').split('\n'), git('status', '--porcelain')]).toEqual([['S out/b.txt', 'S out/new.txt'], '']);

  made = make('split', () => { git('config', 'core.splitIndex', 'true'); write('a.txt', 'a\n'); write('b.txt', 'b\n'); }, () => write('a.txt', 'A\n'));
  await doTake(take(made));
  expect(git('status', '--porcelain')).toBe('');
  write('b.txt', 'B\n');
  git('commit', '-qam', 'goes on');
  expect(git('fsck', '--no-dangling')).toBe('');

  made = make('capitals', () => write('readme.md', 'one\n'), () => { git('mv', '-f', 'readme.md', 'README.md'); write('README.md', 'two\n'); });
  await doTake(take(made));
  expect(readdirSync(folder).filter((name) => name !== '.git')).toEqual(['README.md']);
  expect(readFileSync(join(folder, 'README.md'), 'utf8')).toBe('two\n');
  expect(git('status', '--porcelain')).toBe('');
  for (const name of ['ends', 'sparse', 'split', 'capitals']) rmSync(join(room, name), { recursive: true, force: true });
});
