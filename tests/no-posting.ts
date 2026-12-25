import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterAll } from 'vitest';

// Runs before each test file. Nothing in these tests may reach a real account: the programs that could
// are in front of the real ones and refuse, git only knows places on this disk, and no token is there.

const bin = mkdtempSync(join(tmpdir(), 'puffin-no-posting-'));
const refuse = (name: string) => `#!/bin/sh\necho "The real ${name} does not run in tests." >&2\nexit 97\n`;
for (const name of ['gh', 'glab', 'hub', 'tea', 'ssh', 'scp', 'sftp']) writeFileSync(join(bin, name), refuse(name), { mode: 0o755 });
process.env.PATH = [bin, process.env.PATH].join(delimiter);
process.env.SHLVL ??= '1'; // Or the engine reads the environment of the terminal, with the real programs in it.
process.env.GIT_ALLOW_PROTOCOL = 'file';
process.env.GH_CONFIG_DIR = join(bin, 'no-login');
for (const name of Object.keys(process.env)) if (/^(GH|GITHUB|GITLAB|GLAB)_.*TOKEN$/.test(name)) delete process.env[name];

for (const name of ['gh', 'glab']) {
  const found = execFileSync('/bin/sh', ['-c', `command -v ${name}`], { encoding: 'utf8' }).trim();
  if (found !== join(bin, name)) throw new Error(`Not started: the real ${found} could run.`);
}
afterAll(() => rmSync(bin, { recursive: true, force: true }));
