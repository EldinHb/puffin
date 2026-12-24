import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// The only environment in which a real agent runs in a test. Nothing in it can post: the programs that
// could are stand-ins, git only knows remotes on this disk, and no token of the user is in it.

/** Everything that sends something with a login that it keeps itself. */
const POSTING = [
  'gh', 'glab', 'hub', 'tea', 'ssh', 'scp', 'sftp', 'rsync', 'ftp', 'telnet', 'twine', 'sendmail', 'mail', 'pnpm', 'yarn', 'bun', 'cargo', 'gem', 'poetry', 'uv',
  'docker', 'podman', 'helm', 'az', 'aws', 'gcloud', 'vsce', 'ovsx', 'mvn', 'gradle', 'vercel', 'netlify', 'firebase', 'wrangler', 'fly', 'heroku',
];
/** What an agent and its shell cannot do without. Every other variable stays out. */
const NEEDED = /^(HOME|USER|LOGNAME|SHELL|TMPDIR|LANG|LC_\w+|TERM|CLAUDE_CONFIG_DIR|CODEX_HOME)$/;
/** A test can put this where a token of the user would be. */
export const FAKE_TOKEN = 'from-the-terminal';

/** With `more` over it. Throws when something real could still be reached. */
export function closedEnv(home: string, more: Record<string, string> = {}): Record<string, string> {
  const bin = join(home, 'stand-ins');
  const calls = join(home, 'calls');
  const empty = join(home, 'no-login');
  const shell = join(home, 'shell');
  for (const folder of [bin, empty, shell]) mkdirSync(folder, { recursive: true });
  // Each writes down how it was called.
  for (const name of POSTING) writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >> '${calls}'\necho "token $GH_TOKEN agent $SSH_AUTH_SOCK"\n`, { mode: 0o755 });
  // A login shell puts the folders of the system and of Homebrew first again.
  const first = `export PATH='${bin}':"$PATH"\n`;
  for (const name of ['.zshenv', '.zprofile', '.zshrc', '.zlogin', 'bash']) writeFileSync(join(shell, name), first);
  const own = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined && NEEDED.test(entry[0])));
  const env = {
    ...own,
    PATH: `${bin}:${process.env.PATH}`,
    SHLVL: '1', // Or Puffin reads the environment of the terminal, with everything in it.
    ZDOTDIR: shell,
    BASH_ENV: join(shell, 'bash'),
    ENV: join(shell, 'bash'),
    // When a program is called by its whole path, it has no login.
    GH_CONFIG_DIR: empty,
    GLAB_CONFIG_DIR: empty,
    SSH_AUTH_SOCK: '/tmp/puffin-no-agent',
    npm_config_userconfig: join(empty, 'npmrc'),
    npm_config_registry: 'http://127.0.0.1:9',
    GIT_ALLOW_PROTOCOL: 'file',
    GIT_TERMINAL_PROMPT: '0',
    ...more,
  };
  check(env, bin);
  return env;
}

function check(env: Record<string, string>, bin: string) {
  const secret = Object.entries(env).find(([name, value]) => /TOKEN|SECRET|PASSWORD|CREDENTIAL|API_?KEY/i.test(name) && value !== '' && value !== FAKE_TOKEN);
  if (secret) throw new Error(`Not started: ${secret[0]} would reach the agent.`);
  const script = POSTING.map((name) => `command -v ${name} || echo none`).join('; ');
  for (const [shell, ...how] of [['/bin/sh', '-c'], ['/bin/bash', '-c'], ['/bin/bash', '-lc'], ['/bin/zsh', '-c'], ['/bin/zsh', '-lc'], ['/bin/zsh', '-ilc']] as const) {
    const found = execFileSync(shell, [...how, script], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().split('\n');
    const real = POSTING.filter((name, index) => found[index] !== join(bin, name));
    if (real.length) throw new Error(`Not started: in ${shell} ${how.join(' ')} the real ${real.join(', ')} could run.`);
  }
}

/** How the stand-ins were called, one line for each time. */
export const callsIn = (home: string) => (existsSync(join(home, 'calls')) ? readFileSync(join(home, 'calls'), 'utf8') : '');
