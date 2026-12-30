import { spawn } from 'node:child_process';
import { mkdirSync, symlinkSync } from 'node:fs';
import { createServer, type AddressInfo, type Server } from 'node:net';
import { homedir, platform } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { runCommand } from '../src/engine/run-command.ts';
import type { Store } from '../src/engine/store.ts';
import type { Worktree } from '../src/protocol/index.ts';
import { isOpen, outside } from './outside.ts';
import { gitIn, home, write } from './worktree-client.ts';

const store = { addProcess: () => {}, removeProcess: () => {}, write: (work: () => void) => work() } as unknown as Store;
let top: string;
const run = (command: string, opened: string[] = [], asksWhy = false) => runCommand(store, { top, folder: top } as Worktree, command, { hidden: [join(home, 'hidden')], opened, asksWhy }, new AbortController().signal);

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
    // In one run, because each takes some seconds to begin.
    const tries = [`cat '${join(home, 'hidden/private.txt')}'`, 'cat link', 'touch ../outside.txt', 'echo x > .git/hooks/pre-commit'];
    const { output } = await run(tries.map((one) => `(${one}) && echo WORKED`).join('\n'));
    expect(output.match(/not permitted/g)).toHaveLength(tries.length);
    expect(output).not.toMatch(/WORKED|PRIVATE/);
    expect((await run('echo "[$MY_TOKEN]"')).output).toBe('[]\n');
  });

  test('get nothing out and nothing of the user in, but talk with their own servers', async () => {
    const { all, reached, hasMarker } = await outside(home, top, async (command) => (await run(command)).output);
    expect(all.size).toBeGreaterThan(30);
    expect([isOpen(all).filter((name) => name !== 'own-server' && name !== 'ping'), reached, hasMarker], [...all].join('\n')).toEqual([[], [], false]);
    expect(isOpen(all)).toContain('own-server');
    // Again and again: macOS did pass over a rule for some ports and not for others.
    const servers = await Promise.all(Array.from({ length: 30 }, () => new Promise<Server>((resolve) => {
      const server = createServer((socket) => socket.on('error', () => {})).listen(0, '127.0.0.1', () => resolve(server));
    })));
    const ports = servers.map((server) => (server.address() as AddressInfo).port);
    const reach = ports.map((port) => `/usr/bin/nc -z -w 1 127.0.0.1 ${port} && echo in ${port}`).join('\n');
    expect((await run(`${reach}; echo end`, [`localhost:${ports[0]}`])).output.split('\n').filter((line) => /^(in|end)/.test(line))).toEqual([`in ${ports[0]}`, 'end']);
    for (const server of servers) server.close();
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

  test('see nothing of a user without any tools in their home either', async () => {
    write('own-home/.pgpass', 'KEY-OF-THE-USER\n', home);
    vi.stubEnv('PATH', '/usr/bin:/bin');
    expect((await run(`echo runs; cat '${join(home, 'own-home/.pgpass')}'`)).output).toMatch(/^runs\ncat: .* not permitted\n$/);
  });

  test('say what they miss, and get what the user opened', async () => {
    write('own-home/data/set.json', 'SET\n', home);
    const file = join(home, 'own-home/data/set.json');
    expect((await run('cat ~/data/set.json', [], true)).wants).toEqual({ places: [file], about: `The tests say that they need ${file}. Puffin cannot tell whether that is so.` });
    expect((await run(`cat '${file}'`, [], true)).wants).toEqual({ places: [file], about: `The sandbox refused them ${file}.` });
    expect(await run('cat ~/data/set.json', [file])).toMatchObject({ hasWorked: true, output: 'SET\n' });
    expect((await run(`echo x > '${file}'`, [file])).hasWorked).toBe(false);
  });

  test('cannot have the user open what they only print, and a port comes with the program that listens', async () => {
    write('own-home/data/set.json', 'SET\n', home);
    write('own-home/tax/x', 'KEY-OF-THE-USER\n', home);
    const data = join(home, 'own-home/data/set.json');
    const server = spawn(process.execPath, ['-e', "const s = require('net').createServer().listen(0, '127.0.0.1', () => console.log(s.address().port))"], { stdio: ['ignore', 'pipe', 'ignore'] });
    try {
      const port = Number(await new Promise((resolve) => server.stdout.once('data', resolve)));
      // It can read its own rules, but the log takes nothing from a program.
      const lies = `echo "EACCES: '${join(home, 'own-home/tax')}'"; echo "connect EPERM 127.0.0.1:5432"; /usr/bin/logger "Sandbox: cat(1) deny(1) file-read-data ${join(home, 'own-home/tax')}\n$(grep -o 'puffin-[0-9a-f-]\\{36\\}' "$(dirname "$TMPDIR")/rules.sb" | head -1)"`;
      const { output, wants } = await run(`${lies}; cat '${data}'; node -e "require('net').connect(${port}, '127.0.0.1').on('error', ({ message }) => console.log(message))"; false`, [], true);
      expect(output).toContain('5432');
      expect(wants).toEqual({ places: [data, `localhost:${port}`], about: `The sandbox refused them ${data}, localhost:${port}. On localhost:${port} listens node.` });
    } finally {
      server.kill();
    }
  });
});
