import { mkdirSync, symlinkSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { runCommand } from '../src/engine/run-command.ts';
import type { Store } from '../src/engine/store.ts';
import type { Worktree } from '../src/protocol/index.ts';
import { gitIn, home, write } from './worktree-client.ts';

test.skipIf(platform() !== 'darwin')('the tests of a chat that Puffin runs by itself see only the copy', async () => {
  const top = join(home, 'one-copy');
  mkdirSync(top);
  gitIn(top, 'init', '-q');
  write('hidden/private.txt', 'PRIVATE\n', home);
  symlinkSync(join(home, 'hidden/private.txt'), join(top, 'link'));
  vi.stubEnv('MY_TOKEN', 'secret-value');
  const store = { addProcess: () => {}, removeProcess: () => {} } as unknown as Store;
  const run = (command: string) => runCommand(store, { top, folder: top } as Worktree, command, { hidden: [join(home, 'hidden')] }, new AbortController().signal);
  expect((await run('echo ok > made.txt && cat made.txt && echo "$TMPDIR" > "$TMPDIR/x" && echo fine')).output).toBe('ok\nfine\n');
  for (const command of [`cat '${join(home, 'hidden/private.txt')}'`, 'cat link', `ls '${homedir()}/.ssh'`, `ls '${homedir()}/Documents'`, 'touch ../outside.txt', 'echo x > .git/hooks/pre-commit', '/usr/bin/curl -sS -m 3 http://93.184.215.14', '/usr/bin/security find-generic-password -s puffin-nothing']) {
    const { hasWorked, output } = await run(command);
    expect([command, hasWorked, output.includes('PRIVATE')]).toEqual([command, false, false]);
  }
  expect((await run('echo "[$MY_TOKEN]"')).output).toBe('[]\n');
});
