import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { realPath } from '../src/engine/paths.ts';
import { changesIn, changesOneOf, changesSomething, destroys, destroysFiles, needsGitTool, worksIn } from '../src/engine/risks.ts';

let folder: string;
beforeAll(() => {
  folder = mkdtempSync(join(realpathSync.native(tmpdir()), 'puffin-risks-'));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: folder });
  const write = (name: string, text = 'x\n') => {
    mkdirSync(join(folder, name, '..'), { recursive: true });
    writeFileSync(join(folder, name), text);
  };
  git('init', '-q');
  write('.gitignore', '.env\n*.sqlite\nnode_modules\ndist\nprivate/\n');
  for (const name of ['a.txt', 'src/b.txt', 'my file.txt']) write(name);
  git('add', '.');
  git('commit', '-qm', 'start');
  for (const name of ['new.txt', '.env', 'data/shop.sqlite', 'data/plain.txt', 'node_modules/x/i.js', 'packages/a/dist/o.js', 'private/notes.txt']) write(name);
  execFileSync('git', ['init', '-q', join(folder, 'nested')]);
  write('nested/a.txt');
  symlinkSync('data', join(folder, 'way-in'));
});
afterAll(() => rmSync(folder, { recursive: true }));

test.each([
  'rm .env',
  'rm -rf data',
  'cd data && rm -f shop.sqlite',
  'rm data/*.sqlite',
  "sh -c 'rm .env'",
  'rm -rf private/notes.txt',
  'echo KEY=1 > .env',
  'cat a.txt >| .env',
  'cp a.txt .env',
  'mv a.txt .env',
  'mv .env /tmp/x',
  'mv .env old',
  'mv -n .env old',
  'mv data other',
  'mv "$X" other',
  'mv a.txt private/notes.txt',
  'echo MORE=1 >> .env',
  'echo MORE=1 >>.env',
  'npm test &>> .env',
  'echo x >& .env',
  'echo x 1<> .env',
  'echo x >! .env',
  'echo x | tee -a .env',
  'echo x | tee --append .env',
  'printf x | sudo tee -a .env',
  'ln -sf a.txt .env',
  'ln -f a.txt .env',
  'ln -sf /tmp/.env',
  'dd if=/dev/zero of=.env count=1',
  'perl -pi -e "s/a/b/" .env',
  'perl -i.bak -pe "s/a/b/" .env',
  'ruby -i -pe "x" .env',
  'sed -i.bak s/a/b/ .env',
  'sed -E -i "" s/a/b/ .env',
  'install -m 600 a.txt .env',
  'rsync a.txt .env',
  'rsync -a /tmp/x/ data --delete',
  'rsync --remove-source-files .env /tmp/x',
  'cp -R ./private/. private',
  'ditto a.txt .env',
  'gzip .env',
  'sort -u a.txt -o .env',
  'curl -so .env https://example.com',
  'curl --output=.env https://example.com',
  'wget -O.env https://example.com',
  'patch .env x.patch',
  'patch -p1 < x.patch',
  'cp a.txt x/../.env',
  'echo x | tee .env',
  "sed -i '' s/a/b/ .env",
  'truncate -s 0 .env',
  'rm "$FILE"',
  'rm $(cat list)',
  'cat list | xargs rm',
  'rm way-in/shop.sqlite',
  'git -C data rm -f shop.sqlite',
  'git -C packages -C ../data rm -f shop.sqlite',
  'find . -name "*.txt" -delete',
  'find . -name "*.txt" -exec rm {} +',
  'cd "$X" && rm a.txt',
  'rm -rf .git',
  'rm -rf nested',
  'rm -rf .',
  'git clean -fdx',
  'git clean -ffd',
  'git clean -f -X',
  'git branch -D topic',
  'git branch --delete --force topic',
  'git branch -df topic',
  'git -C src branch -f topic HEAD~1',
  'git checkout -B topic',
  'git switch --force-create topic',
  'git stash drop',
  'git stash clear',
  'env X=1 git stash clear',
  'git gc --prune=now',
  'git prune',
  'git repack -ad',
  'git reflog expire --expire=now --all',
  'git worktree prune',
  'git worktree remove ../other',
  'git worktree remove --force ../other',
  'git update-ref -d refs/heads/topic',
  'git for-each-ref --format="delete %(refname)" refs/puffin | git update-ref --stdin',
  'git tag -d v1',
  'git tag -f v1',
  'git fetch . +main:topic',
  'git submodule update --force',
  'git rebase --update-refs main',
])('asks before: %s', async (command) => {
  expect(await destroys(command, folder, folder)).not.toBeNull();
});

test.each([
  'npm test',
  'rm a.txt new.txt "my file.txt"',
  'rm -rf node_modules packages/a/dist',
  'rm -rf src/*',
  'rm nothing.txt',
  'rm -f data/plain.txt',
  'mv a.txt b.txt',
  'cp .env .env.copy',
  'echo x > a.txt 2>/dev/null',
  'echo x >> a.txt',
  'echo x >> fresh.txt 2>&1',
  'npm test >&2 2>&-',
  'cat < .env',
  'cat .env | tee copy.txt > /dev/null',
  'cat .env | tee -a a.txt',
  'mv src lib',
  'mv a.txt new.txt src',
  'ln -s .env link.txt',
  'dd if=.env of=copy.txt',
  'rsync -a src/ out/',
  'rsync -an --delete src/ data',
  'rsync -a .env host:/x',
  'perl -ne "print" .env',
  'install -d data',
  'sort .env',
  'gzip -c .env',
  'curl -so page.html https://example.com',
  "sed -i '' 's/a/b/' a.txt",
  "sed -n 's/a/b/p' .env",
  'find . -name "*.txt" | head',
  'git add -A && git commit -m "rm .env"',
  'git status --short; git diff; git log --all',
  'git switch -c topic',
  'git checkout -b topic',
  'git checkout -- a.txt',
  'git reset --hard',
  'git clean -fd',
  'git clean -ndx',
  'git branch -d topic',
  'git branch --list',
  'git stash && git stash pop',
  'git stash push -m "drop it"',
  'git rebase main',
  'git fetch origin',
  'git fetch https://example.com/x.git main',
  'git worktree list',
  'git tag v1',
  'git tag --list "v*"',
  'git update-ref --help',
])('does not ask before: %s', async (command) => {
  expect(await destroys(command, folder, folder)).toBeNull();
});

test.each([
  ['git config user.name x', 'set'],
  ['git config set user.name x', 'set'],
  ['git config --unset user.name', 'set'],
  ['git remote add up /x', 'add-remote'],
  ['cd src && git remote set-url origin /x', 'change-remote'],
  ['git branch -u origin/main', 'follow'],
  ['git branch --set-upstream-to=origin/main', 'follow'],
  ['git branch -m new', 'rename-branch'],
  ['git worktree add ../x', 'add-worktree'],
  ["sh -c 'git worktree remove x'", 'remove-worktree'],
  ['git switch -c x --track origin/x', '--track'],
  ['git checkout -t origin/x', '--track'],
  ['git submodule update --init', 'terminal'],
])('points to another way for: %s', (command, way) => {
  expect(needsGitTool(command)).toContain(way);
});

test.each(['git config user.name', 'git config --list', 'git config --get-regexp "^user"', 'git remote -v', 'git branch -a', 'git branch topic', 'git switch topic', 'git switch -c x origin/x', 'git checkout -- -t', 'git worktree list', 'git submodule status', 'git commit -m "git config a b"'])(
  'leaves alone: %s',
  (command) => expect(needsGitTool(command)).toBeNull(),
);

test('a command that changes, moves or deletes the script of a hook is found, and work around it is not', () => {
  const files = [join(folder, 'src/b.txt')];
  const changes = (command: string) => changesOneOf(files, command, folder);
  for (const command of [
    'echo x > src/b.txt', 'echo x >> src/b.txt', 'cd src && rm b.txt', 'rm -rf src', 'mv src old', 'mv a.txt src/b.txt', 'cp a.txt src/b.txt', 'sed -i "" s/a/b/ src/b.txt',
    'echo x | tee -a src/b.txt', `sh -c 'rm src/b.txt'`, 'git mv src/b.txt c.txt', 'rm src/*.txt',
  ]) expect(changes(command), command).toBe(true);
  for (const command of ['sh src/b.txt', 'cat src/b.txt', 'cp src/b.txt c.txt', 'echo x > src/c.txt', 'rm a.txt', 'npm test', 'rm "$X"']) expect(changes(command), command).toBe(false);
  expect(changesOneOf([], 'rm -rf .', folder)).toBe(false);
});

test.each([
  'git reset --hard', 'git reset --har HEAD~1', 'git reset --merge', 'git -C src reset --hard',
  'git checkout -- .', 'git checkout .', 'git checkout a.txt', 'git checkout HEAD a.txt', 'git checkout -f main', 'git checkout --force main', 'git checkout --ours a.txt', "git checkout ':/'", 'git checkout "$X"', 'git -C src checkout b.txt',
  'git restore .', 'git restore --staged --worktree a.txt', 'git restore -SW a.txt', 'git restore --source=HEAD~1 a.txt',
  'git stash', 'git stash -u', 'git stash push -m x', 'git stash save x', 'git stash && git stash pop',
  'git switch --discard-changes main', 'git switch -f main',
  'git read-tree -u --reset HEAD', 'git read-tree -mu HEAD', 'git checkout-index -af',
  'git apply x.patch', 'git apply -R x.patch', 'git apply --index x.patch',
  'git merge --abort', 'git rebase --abort', 'git rebase --skip', 'git cherry-pick --abort', 'git revert --abort', 'git am --abort',
  'git clean -f', 'git clean -fd', 'git rm a.txt', 'git merge-file a.txt b.txt c.txt',
  "sh -c 'git reset --hard'", 'npm test && git restore .',
])('without a checkpoint, this throws work away: %s', (command) => {
  expect(changesSomething(command, folder, folder)).toBe(true);
});

test.each([
  'git status', 'git diff', 'git log --all', 'git add -A && git commit -m "reset --hard"', 'git reset', 'git reset HEAD a.txt', 'git reset --soft HEAD~1', 'git restore --staged a.txt',
  'git checkout main', 'git checkout -b topic', 'git checkout -b topic origin/topic', 'git switch main', 'git switch -c topic', 'git stash list', 'git stash show -p', 'git stash pop',
  'git apply --check x.patch', 'git apply --stat x.patch', 'git merge main', 'git rebase main', 'git rebase --continue', 'git cherry-pick abc', 'git clean -nd', 'git read-tree HEAD', 'git pull', 'git fetch origin',
])('without a checkpoint, this keeps all work: %s', (command) => {
  expect(changesSomething(command, folder, folder)).toBe(false);
});

test('without any checkpoint, everything that deletes or overwrites a file counts', () => {
  for (const command of ['rm a.txt', 'echo x > a.txt', 'cd src && rm b.txt', 'rm "$FILE"', 'cp new.txt a.txt', 'echo x >> a.txt', 'echo x | tee -a a.txt', 'mv a.txt c.txt', 'ln -sf new.txt a.txt']) expect(changesSomething(command, folder, folder), command).toBe(true);
  for (const command of ['ls', 'npm test 2>/dev/null', 'touch b.txt', 'echo x > fresh.txt', 'mkdir -p lib']) expect(changesSomething(command, folder, folder), command).toBe(false);
});

test('a file deep in a folder that git ignores counts too', async () => {
  for (const path of ['private/notes.txt', 'private']) expect(await destroysFiles(folder, [join(folder, path)])).toContain('git ignores');
  mkdirSync(join(folder, 'private/deep/er'), { recursive: true });
  writeFileSync(join(folder, 'private/deep/er/x.js'), 'x');
  expect(await destroysFiles(folder, [join(folder, 'private/deep/er/x.js')])).toContain('git ignores');
});

test('below a file there is nothing to lose, as with `.git` in a linked worktree', async () => {
  expect(await destroys('echo x > a.txt/hooks/x', folder, folder)).toBeNull();
  expect(realPath(join(folder, 'a.txt/hooks/x'))).toBe(join(folder, 'a.txt/hooks/x'));
});

test('a long text in a command is no path, and no fault either', async () => {
  const long = 'why this changed '.repeat(80);
  expect(await destroys(`git commit -m '${long}'`, folder, folder)).toBeNull();
  expect(realPath(join(folder, long))).toBe(join(folder, long));
});

test('a long text in a command that changes files is no fault', () => {
  const command = `sed -i '' 's/a/${'a long text '.repeat(80)}/' a.txt`;
  expect(changesIn(command, folder, folder)).toBe(true);
  expect(worksIn(command, folder, join(folder, 'elsewhere'))).toBe(false);
});

test('a command that goes from a copy to the folder of the user is told from one that stays in the copy', () => {
  const theirs = join(folder, 'garden');
  const copy = join(folder, 'copies/x');
  for (const place of [theirs, copy]) mkdirSync(place, { recursive: true });
  for (const command of [`git -C ${theirs} stash pop`, `cd ${theirs} && git commit -qam x`, 'git -C ../../garden branch -f main', `git --git-dir=${theirs}/.git update-ref refs/heads/main HEAD`, `echo x > ${theirs}/a.txt`, `touch ${theirs}/new.txt`, `sh -c "cd ${theirs}; git reset --hard"`]) expect(worksIn(command, copy, theirs), command).toBe(true);
  for (const command of ['git stash pop', 'git switch feature && git commit -qam x', `git -C ${theirs} log`, `cat ${theirs}/a.txt`, 'echo x > a.txt', `diff ${theirs}/a.txt a.txt`]) expect(worksIn(command, copy, theirs), command).toBe(false);
});

test('a git command that only shows something in the folder of the user is no change of it', () => {
  const theirs = join(folder, 'garden');
  const copy = join(folder, 'copies/a/garden');
  const git = `git -C ${theirs}`;
  for (const words of [
    'branch', 'branch --show-current', 'branch -avv', 'branch --list "fix/*"', 'branch --contains HEAD', 'branch --sort=-committerdate --format="%(refname)"', 'tag', 'tag -l "v*"', 'tag -n3', 'stash list', 'stash show -p', 'worktree list --porcelain',
    'reflog', 'reflog -8 --date=relative', 'reflog show main', 'remote', 'remote -v', 'remote get-url origin', 'ls-remote --heads origin', 'config --get user.name', 'config --list', 'submodule status', 'check-ignore -v a.txt',
  ]) expect(worksIn(`${git} ${words}`, copy, theirs), words).toBe(false);
  for (const words of [
    'branch new', 'branch -v new', 'branch -D old', 'branch -m old new', 'branch --list -D old', 'branch --unset-upstream', 'branch --edit-description', 'branch $what', 'tag v2', 'tag -d v1', 'tag -a v2 -m x', 'stash', 'stash -u', 'stash drop', 'stash pop', 'worktree add ../x',
    'worktree remove x', 'worktree prune', 'reflog expire --all', 'reflog delete HEAD@{1}', 'remote add x y', 'remote -v update', 'remote set-url origin x', 'config user.name x', 'config --unset user.name', 'config --edit', 'submodule update', `log --output=${theirs}/a.txt`,
  ]) expect(worksIn(`${git} ${words}`, copy, theirs), words).toBe(true);
  expect(worksIn(`echo new | xargs ${git} branch`, copy, theirs)).toBe(true);
  expect(worksIn(`git log --output=${theirs}/a.txt`, copy, theirs)).toBe(true);
  // What an agent asks when it looks at how things stand. It once got a question as if it changes the folder.
  expect(worksIn(`R=${theirs}; for d in */garden; do echo "$d $(git -C $d branch --show-current)"; done; git -C $R status --short | head; git -C $R log -3 | cut -c1-120; git -C $R reflog -8 --date=relative | cut -c1-140; git -C $R stash list | head -5; git -C $R worktree list`, copy, theirs)).toBe(false);
});

test('a command that changes or makes something in a project that is only read is found, and one that reads it is not', () => {
  const other = join(folder, 'src');
  for (const command of ['touch src/x.txt', 'mkdir -p src/lib', 'rm src/b.txt', 'echo x > src/x.txt', 'cd src && touch x.txt', 'cp a.txt src/', 'rm -rf .']) expect(changesIn(command, folder, other), command).toBe(true);
  for (const command of ['cat src/b.txt', 'cp src/b.txt b.txt', 'touch x.txt', 'cd src && ls', 'grep -r x src > found.txt']) expect(changesIn(command, folder, other), command).toBe(false);
});
