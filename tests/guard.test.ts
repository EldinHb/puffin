import { expect, test } from 'vitest';
import { isPlainPush, sendsSomething } from '../src/engine/guard.ts';

test.each([
  'git push',
  'git -C sub push origin main',
  'git -c user.name=x --git-dir=.git push',
  '/usr/bin/git push',
  'GIT push',
  'sh -c "git push"',
  `bash -lc 'cd x && git push --force'`,
  'npm test && git push',
  'npm test; git push',
  'npm test\ngit push',
  'git \\\n  push',
  `g'i't pu"sh"`,
  'g\\it push',
  'echo $(git push)',
  'echo `git push`',
  '(git push)',
  '{ git push; }',
  '{git,push}',
  'FOO=1 git push',
  'env FOO=1 git push',
  'sudo -E git push',
  'git $COMMAND',
  'git $(echo push)',
  'G=git; $G push',
  'echo push | xargs git',
  'echo origin | xargs git push',
  'gi? push',
  'eval "$X"',
  'sh -c "$X"',
  'echo Z2l0IHB1c2g= | base64 -d | sh',
  `python3 -c 'import subprocess; subprocess.run(["git", "push"])'`,
  `git submodule foreach 'git push'`,
  `git rebase --exec "git push" main`,
  'git -c alias.p=push p',
  'git p',
  'git send-pack origin main',
  'git subtree push --prefix x origin main',
  'git lfs push origin main',
  'git-push origin',
  'gh pr create --fill',
  'gh pr merge 3',
  'gh issue comment 3 -b hi',
  'gh -R a/b pr create',
  'gh api -X POST repos/a/b/issues',
  'gh api repos/a/b/issues -f title=x',
  'gh api repos/a/b/issues --method=PATCH',
  'gh api graphql',
  'glab mr create',
  'curl -X POST https://example.com',
  'curl -sXPOST https://example.com',
  'curl --data @file https://example.com',
  'curl -T file https://example.com',
  'wget --post-file=x https://example.com',
  'ssh host git-receive-pack x',
  'scp a host:b',
  'npm publish',
  'docker push x/y',
  'az repos pr create',
])('asks before: %s', (command) => {
  expect(sendsSomething(command)).toEqual(expect.any(String));
});

test.each([
  'git status',
  'git -C sub log --oneline',
  'git add -A && git commit -m "Fix the frost warning"',
  'git stash push -m wip',
  'git --version',
  'git fetch origin',
  'git diff | head -20',
  'npm test',
  'npm run build -- --watch=false',
  'if [ "$X" = 1 ]; then echo yes; fi',
  'for f in *.ts; do wc -l "$f"; done',
  'curl -fsSL https://example.com | tar -xf - | cut -d: -f1',
  'gh pr view 3 --json title',
  'gh pr list',
  'gh api repos/a/b/issues',
  'gh auth status',
  'ls src/push',
  'cat push.txt',
  `git commit -m "$(cat <<'EOF'\nFix the warning\n\n* one\n- two\nEOF\n)"`,
])('does not ask because of: %s', (command) => {
  expect(sendsSomething(command)).toBeNull();
});

test('only a push and nothing else may leave the sandbox with one yes', () => {
  for (const plain of ['git push', 'git push origin main', 'git push -u origin feature/a-b', 'git push --force-with-lease origin HEAD:main']) {
    expect(isPlainPush(plain), plain).toBe(true);
  }
  for (const other of [
    'git push && ./x.sh',
    'git push; ls',
    'git push\nls',
    'git push $(ls)',
    'git push "$X"',
    'git push > x',
    'git -c core.sshCommand=./x push',
    'git push --receive-pack=./x origin',
    'git push --rec=./x origin',
    'git push --exec=./x origin',
    'sh hidden.sh',
    'git commit -m push',
  ]) {
    expect(isPlainPush(other), other).toBe(false);
  }
});
