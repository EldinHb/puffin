import { chmodSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, expect, test } from 'vitest';
import { gitPlugin } from '../src/plugins/git/engine.ts';
import { eventually, firstOf, online, openTrusted, stop, type TestClient } from './engine-client.ts';
import { git, project, read, startReal, write } from './worktree-client.ts';

// Going back to before a merge, rebase, cherry-pick, revert or `git am` that is not finished, with real
// git. Whatever the user had made meanwhile is under Kept files, also when git cleaned up since.

const g = gitPlugin;
let client: TestClient;
let one: { repositoryId: string };

const problem = (work: Promise<unknown>) => work.then(() => null, (error: Error) => error.message);
const kept = async () => (await client.ask('listKept', {})).kept;
const goBack = () => client.call(g, 'giveUp', one);
const cleanUp = () => {
  git('reflog', 'expire', '--expire=now', '--all');
  git('gc', '-q', '--prune=now');
};
const stops = (...args: string[]) => expect(() => git(...args)).toThrow();
function commit(path: string, text: string, message: string) {
  write(path, text);
  git('add', '-f', path);
  git('commit', '-qm', message);
}

beforeEach(async () => {
  stop();
  // On main and on "side" the same line became something else.
  git('switch', '-qc', 'side');
  commit('a.txt', 'side\n', 'side');
  git('switch', '-q', 'main');
  commit('a.txt', 'main\n', 'main');
  await startReal([g]);
  client = await online();
  one = { repositoryId: firstOf(client, await openTrusted(client, project)).id };
});

const BEGIN: [string, () => void][] = [
  ['merge', () => stops('merge', 'side')],
  ['rebase', () => stops('rebase', 'side')],
  ['cherry-pick', () => stops('cherry-pick', 'side')],
  ['revert', () => {
    commit('a.txt', 'newer\n', 'newer');
    stops('revert', '--no-edit', 'HEAD~1');
  }],
  ['git am', () => {
    writeFileSync(join(project, '../side.patch'), `${git('format-patch', '-1', '--stdout', 'side')}\n`);
    stops('am', '-3', '../side.patch');
  }],
];
test.each(BEGIN)('a file that was staged and then deleted is kept when a %s is given up', async (what, begin) => {
  begin();
  const states = await client.watch(g, 'state', one);
  await eventually(() => expect(states.at(-1)?.busyWith).toBe(what));
  expect(await problem(client.call(g, 'commit', { ...one, message: 'x' }))).toBe(`A ${what} is not finished here.`);
  const branch = git('rev-parse', 'main');
  write('new.txt', 'only staged\n');
  git('add', 'new.txt');
  rmSync(join(project, 'new.txt'));
  write('a.txt', 'half solved\n');
  expect(await goBack()).toEqual({ commits: [] });
  expect([git('rev-parse', 'main'), git('status', '--short')]).toEqual([branch, '']);
  cleanUp();
  const [found, ...more] = await kept();
  expect([found!.kind, found!.files, more]).toEqual(['replaced-by-git', ['a.txt', 'new.txt'], []]);
  expect([read('old/a.txt', found!.place), read('staged/new.txt', found!.place)]).toEqual(['half solved\n', 'only staged\n']);
});

test('a solution that was staged and then changed again: both are kept', async () => {
  stops('rebase', 'side');
  write('a.txt', 'solved\n');
  git('add', 'a.txt');
  write('a.txt', 'solved, and more\n');
  await goBack();
  cleanUp();
  const [found] = await kept();
  const inside = join(found!.place, '..');
  expect([read('old/a.txt', inside), read('staged/a.txt', inside)]).toEqual(['solved, and more\n', 'solved\n']);
});

test('a merge that git does not end is told in words, changes nothing and keeps nothing', async () => {
  commit('b.txt', 'b on main\n', 'b');
  git('switch', '-q', 'side');
  commit('b.txt', 'b on side\n', 'b');
  git('switch', '-q', 'main');
  stops('merge', 'side');
  write('a.txt', 'solved\n');
  git('add', 'a.txt');
  write('a.txt', 'solved, and more\n');
  expect(await problem(goBack())).toBe('You changed a.txt again after you staged it, and git does not go back then. Nothing was changed.');
  expect([read('a.txt'), git('show', ':a.txt'), await kept()]).toEqual(['solved, and more\n', 'solved', []]);
  git('add', 'a.txt');
  await goBack();
  expect((await kept()).map(({ files }) => files)).toEqual([['a.txt', 'b.txt']]);
});

test('a file that git ignores is kept when what it goes back to has one in its place', async () => {
  // Main has main.log and logs/x, and the side ignores both.
  commit('main.log', 'of main\n', 'log');
  commit('logs/x', 'of main\n', 'logs');
  commit('folder.log', 'of main\n', 'folder');
  git('switch', '-q', 'side');
  commit('.gitignore', '*.log\nlogs\n', 'ignore');
  git('switch', '-q', 'main');
  stops('rebase', 'side');
  write('main.log', 'mine\n');
  write('logs', 'mine too\n');
  write('folder.log/inside.txt', 'mine as well\n');
  await goBack();
  expect([read('main.log'), read('logs/x'), read('folder.log')]).toEqual(['of main\n', 'of main\n', 'of main\n']);
  const [found] = await kept();
  expect(found!.files).toEqual(['a.txt', 'folder.log/inside.txt', 'logs', 'main.log']);
  expect(['main.log', 'logs', 'folder.log/inside.txt'].map((path) => read(path, found!.place))).toEqual(['mine\n', 'mine too\n', 'mine as well\n']);
});

test('a commit of a rebase that stopped is told, and stays as long as what is kept', async () => {
  commit('c.txt', 'c\n', 'just mine');
  stops('rebase', 'side');
  write('a.txt', 'solved\n');
  git('add', 'a.txt');
  git('commit', '-qm', 'solved by hand');
  commit('extra.txt', 'extra\n', 'made in between');
  const made = git('rev-parse', 'HEAD');
  const { commits } = await goBack();
  expect(commits.map(({ title }) => title)).toEqual(['made in between', 'solved by hand']);
  cleanUp();
  expect(git('show', `${made}:extra.txt`)).toBe('extra');
  const [found] = await kept();
  expect([found!.fileCount, found!.commits.map(({ id }) => id)]).toEqual([0, commits.map(({ id }) => id)]);
  await client.ask('deleteKept', { ids: [found!.id] });
  expect(git('for-each-ref', 'refs/puffin/kept-commits')).toBe('');
  cleanUp();
  expect(() => git('cat-file', '-e', made)).toThrow();
});

const SERIES: [string, () => void][] = [
  ['cherry-pick', () => {
    git('switch', '-q', 'side');
    commit('b.txt', 'side\n', 'side again');
    git('switch', '-q', 'main');
    commit('b.txt', 'main\n', 'main again');
    stops('cherry-pick', 'side~1', 'side');
  }],
  ['revert', () => {
    for (const text of ['one', 'two']) for (const path of ['a.txt', 'b.txt']) commit(path, `${text}\n`, `${path} ${text}`);
    stops('revert', '--no-edit', 'HEAD~3', 'HEAD~2');
  }],
];
test.each(SERIES)('a solution that was committed in a series of %s is told and stays', async (what, begin) => {
  begin();
  const branch = git('rev-parse', 'main');
  write('a.txt', 'solved\n');
  git('add', 'a.txt');
  git('commit', '-qm', 'solved by hand');
  const made = git('rev-parse', 'HEAD');
  stops(what, '--continue');
  const { commits } = await goBack();
  expect(commits).toEqual([{ id: made, title: 'solved by hand' }]);
  expect([git('rev-parse', 'main'), git('status', '--short')]).toEqual([branch, '']);
  cleanUp();
  expect(git('show', `${made}:a.txt`)).toBe('solved');
  expect((await kept())[0]!.commits).toEqual(commits);
});

test('a stash that clashes is said as a clash, and going back keeps the stash and what was solved', async () => {
  const states = await client.watch(g, 'state', one);
  write('a.txt', 'stashed\n');
  write('b.txt', 'stashed too\n');
  git('stash', '-q');
  commit('a.txt', 'newer\n', 'newer');
  stops('stash', 'pop');
  await eventually(() => expect(states.at(-1)?.busyWith).toBe('clash'));
  for (const call of [() => client.call(g, 'commit', { ...one, message: 'x' }), () => client.call(g, 'pull', { ...one, how: null })]) expect(await problem(call())).toBe('Two versions still clash here.');
  expect(await problem(client.call(g, 'discard', { ...one, paths: ['a.txt'] }))).toMatch(/^Two versions of a\.txt still clash in .*\. Nothing was changed\.$/);
  write('a.txt', 'half solved\n');
  await goBack();
  await eventually(() => expect(states.at(-1)).toMatchObject({ busyWith: null, files: [] }));
  expect([read('a.txt'), git('stash', 'list').split('\n').length]).toEqual(['newer\n', 1]);
  const [found] = await kept();
  expect([found!.files, read('a.txt', found!.place)]).toEqual([['a.txt', 'b.txt'], 'half solved\n']);
});

test('nothing is kept when nothing goes', async () => {
  commit('more.txt', '1\n', 'more');
  git('switch', '-q', 'side');
  commit('own.txt', '1\n', 'own');
  git('switch', '-q', 'main');
  git('revert', '--no-commit', 'HEAD'); // It has no clash, and the user did nothing.
  git('reset', '-q', '--hard');
  git('config', 'merge.conflictStyle', 'merge');
  write('notes.txt', 'beside it\n');
  git('bisect', 'start');
  expect(await problem(goBack())).toBe('Puffin does not end a bisect.');
  git('bisect', 'reset');
  write('.git/MERGE_HEAD', `${git('rev-parse', 'side')}\n`);
  await goBack();
  await eventually(() => expect(readFileSync(join(project, 'notes.txt'), 'utf8')).toBe('beside it\n'));
  expect(await kept()).toEqual([]);
});

test('what is kept can be deleted when its repository is gone, and takes no other ref with it', async () => {
  const keep = async () => {
    stops('rebase', 'side');
    write('a.txt', 'solved\n');
    git('add', 'a.txt');
    git('commit', '-qm', 'solved by hand');
    await goBack();
    return (await kept())[0]!;
  };
  const about = (folder: string) => join(folder, 'about.json');
  const main = git('rev-parse', 'main');
  // Its list names something else.
  for (const ref of ['refs/heads/side', 'refs/puffin/kept-commits/../../heads/side']) {
    const one = await keep();
    const list = JSON.parse(readFileSync(about(one.id), 'utf8')) as { held: { ref: string; commit: string } };
    writeFileSync(about(one.id), JSON.stringify({ ...list, held: { ...list.held, ref, commit: git('rev-parse', 'side') } }));
    await client.ask('deleteKept', { ids: [one.id] });
    expect([git('rev-parse', 'main'), git('branch', '--list', 'side').trim()]).toEqual([main, 'side']);
    git('update-ref', '-d', list.held.ref);
  }
  const { id } = await keep();
  renameSync(join(project, '.git'), join(project, 'not-git'));
  try {
    await client.ask('deleteKept', { ids: [id] });
    expect(await kept()).toEqual([]);
  } finally {
    renameSync(join(project, 'not-git'), join(project, '.git'));
  }
});

test('going back that fails while it copies changes nothing and keeps nothing', async () => {
  stops('rebase', 'side');
  write('a.txt', 'solved\n');
  git('add', 'a.txt');
  git('commit', '-qm', 'solved by hand');
  write('closed.txt', 'closed\n');
  git('add', 'closed.txt');
  chmodSync(join(project, 'closed.txt'), 0);
  const before = git('rev-parse', 'HEAD');
  expect(await problem(goBack())).not.toBeNull();
  expect([git('rev-parse', 'HEAD'), await kept(), git('for-each-ref', 'refs/puffin/kept-commits')]).toEqual([before, [], '']);
  chmodSync(join(project, 'closed.txt'), 0o644);
  expect(read('closed.txt')).toBe('closed\n');
  await goBack();
  expect((await kept())[0]!.files).toEqual(['closed.txt']);
});
