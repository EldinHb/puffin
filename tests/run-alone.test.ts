import { mkdirSync, symlinkSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { runCommand } from '../src/engine/run-command.ts';
import type { Store } from '../src/engine/store.ts';
import type { Worktree } from '../src/protocol/index.ts';
import { isOpen, outside } from './outside.ts';
import { gitIn, home, write } from './worktree-client.ts';

const store = { addProcess: () => {}, removeProcess: () => {} } as unknown as Store;
let top: string;
const run = (command: string, opened: string[] = []) => runCommand(store, { top, folder: top } as Worktree, command, { hidden: [join(home, 'hidden')], opened }, new AbortController().signal);

describe.skipIf(platform() !== 'darwin')('the tests of a chat that Puffin runs by itself', () => {
  beforeEach(() => {
    top = join(home, 'one-copy');
    mkdirSync(top);
    gitIn(top, 'init', '-q');
    // The home of the user, with what the reviewer could read at the top of it.
    vi.stubEnv('HOME', join(home, 'own-home'));
    vi.stubEnv('PATH', `${dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`);
  });
  afterEach(() => vi.unstubAllEnvs());

  test('see only the copy', async () => {
    write('hidden/private.txt', 'PRIVATE\n', home);
    symlinkSync(join(home, 'hidden/private.txt'), join(top, 'link'));
    vi.stubEnv('MY_TOKEN', 'secret-value');
    expect((await run('echo ok > made.txt && cat made.txt && echo "$TMPDIR" > "$TMPDIR/x" && echo fine')).output).toBe('ok\nfine\n');
    for (const command of [`cat '${join(home, 'hidden/private.txt')}'`, 'cat link', 'touch ../outside.txt', 'echo x > .git/hooks/pre-commit', '/usr/bin/security find-generic-password -s puffin-nothing']) {
      const { hasWorked, output } = await run(command);
      expect([command, hasWorked, output.includes('PRIVATE')]).toEqual([command, false, false]);
    }
    expect((await run('echo "[$MY_TOKEN]"')).output).toBe('[]\n');
  });

  test('get nothing out and nothing of the user in, but talk with their own servers', async () => {
    const { all, reached, hasMarker } = await outside(home, top, async (command) => (await run(command)).output);
    expect(all.size).toBeGreaterThan(30);
    expect([isOpen(all).filter((name) => name !== 'own-server' && name !== 'ping'), reached, hasMarker], [...all].join('\n')).toEqual([[], [], false]);
    expect(isOpen(all)).toContain('own-server');
  });

  test('can use git, node and other programs, with a home of their own', async () => {
    write('own-home/.gitconfig', '[user]\n\tname = Of the user\n', home);
    const { output, hasWorked } = await run(`set -e; git status --short; git config user.name || echo no name; echo x > ~/x; cat ~/x
node -e "const { spawnSync } = require('child_process'); console.log(spawnSync('node', ['-p', '40+2']).stdout.toString(), require('os').tmpdir().length > 0)"
python3 -c 'import tempfile, socket; print(tempfile.mkstemp()[0] > 0, socket.gethostbyname("localhost"))'
echo 'int main(){return 0;}' > "$TMPDIR/a.c" && cc -include stdio.h -o "$TMPDIR/a" "$TMPDIR/a.c" && "$TMPDIR/a" && echo compiled
sleep 5 & kill $!; echo end`);
    expect(output).toMatch(/no name\nx\n42\n true\nTrue 127\.0\.0\.1\ncompiled\n[^]*end\n$/);
    expect([hasWorked, homedir()]).toEqual([true, join(home, 'own-home')]);
  });

  test('say what they miss, and get what the user opened', async () => {
    write('own-home/data/set.json', 'SET\n', home);
    const file = join(home, 'own-home/data/set.json');
    expect((await run('cat ~/data/set.json')).wants).toEqual([file]);
    expect((await run(`cat '${file}'`)).wants).toEqual([file]);
    expect(await run('cat ~/data/set.json', [file])).toEqual({ hasWorked: true, output: 'SET\n' });
    expect((await run(`echo x > '${file}'`, [file])).hasWorked).toBe(false);
  });
});
