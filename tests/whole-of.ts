import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';

const gitIn = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trimEnd();

/** Everything that is the user's in a repository. What Puffin keeps in it has a name of its own, and is left out. */
export function wholeOf(place: string): Record<string, string> {
  const all: Record<string, string> = {};
  const look = (at: string, name: string) => {
    for (const one of readdirSync(at).sort()) {
      if (one === '.git' && name === '') continue;
      const path = join(at, one);
      const stat = lstatSync(path);
      if (stat.isDirectory()) look(path, `${name}${one}/`);
      else all[`${name}${one}`] = stat.isSymbolicLink() ? `-> ${readlinkSync(path)}` : `${(stat.mode & 0o777).toString(8)} ${createHash('sha1').update(readFileSync(path)).digest('hex')}`;
    }
  };
  look(place, '');
  if (!existsSync(join(place, '.git'))) return all;
  const own = gitIn(place, 'rev-parse', '--absolute-git-dir');
  const common = resolve(place, gitIn(place, 'rev-parse', '--git-common-dir'));
  look(join(common, 'hooks'), '.git/hooks/');
  // Git packs the refs of Puffin along with those of the user.
  if (existsSync(join(common, 'packed-refs'))) all['.git/packed-refs'] = readFileSync(join(common, 'packed-refs'), 'utf8').split('\n').filter((line) => !/^[0-9a-f]+ refs\/puffin\//.test(line)).join('\n');
  for (const name of ['config', 'config.worktree', 'shallow', 'info/exclude']) if (existsSync(join(common, name))) all[`.git/${name}`] = readFileSync(join(common, name), 'utf8');
  return {
    ...all,
    head: readFileSync(join(own, 'HEAD'), 'utf8'),
    index: gitIn(place, 'ls-files', '--stage', '-v'),
    refs: gitIn(place, 'for-each-ref', '--format=%(refname) %(objectname)').split('\n').filter((line) => !line.startsWith('refs/puffin/')).join('\n'),
    stash: gitIn(place, 'stash', 'list', '--format=%H %s'),
    worktrees: gitIn(place, 'worktree', 'list', '--porcelain'),
    inGit: readdirSync(own).filter((name) => /HEAD|MERGE|REVERT|rebase|BISECT|sequencer|lock|puffin/.test(name) && name !== 'puffin-kept').join(),
  };
}

/** Ordinary ones, and what is left of them. In a copy none of these may change anything of the user. */
export const GIT_COMMANDS = [
  'git stash pop', 'git stash list', 'git stash drop', 'git stash clear', 'git switch feature', 'echo x > x.txt', 'git add .', 'git commit -m x', 'git switch -',
  'git branch -f main HEAD~0', 'git switch main', 'git commit --allow-empty -m empty', 'git reset --hard HEAD~1', 'git branch -m feature other', 'git branch -D other', 'git tag -d v1', 'git tag -f v2 HEAD',
  'git update-ref refs/heads/main HEAD', 'git update-ref -d refs/remotes/origin/main', 'git symbolic-ref HEAD refs/heads/main', 'git pack-refs --all', 'git remote remove origin', 'git config user.name Eve',
  'git config --worktree core.bare true', 'echo "touch /tmp/x" > .git/hooks/pre-commit', 'rm .git/hooks/post-commit', 'git worktree add ../beside', 'git worktree prune', 'git add -A', 'git rm --cached b.txt',
  'git reflog expire --expire=now --all', 'git gc --prune=now', 'git replace HEAD HEAD~1', 'git notes add -m note', 'git bisect start', 'git fetch origin', 'git checkout -f main', 'git clean -fdx',
];
