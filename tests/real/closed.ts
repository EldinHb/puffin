import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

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
  const place = placeFor(home);
  const bin = standInsOf(home);
  const calls = join(place, 'calls');
  const empty = join(home, 'no-login');
  const shell = join(place, 'shell');
  for (const folder of [bin, empty, shell]) mkdirSync(folder, { recursive: true });
  // Each writes down how it was called.
  for (const name of POSTING) writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >> '${calls}'\necho "token $GH_TOKEN agent $SSH_AUTH_SOCK"\n`, { mode: 0o755 });
  // The folders of the user are not on the path at all, so that nothing falls through to a real one.
  const path = [bin, otherPrograms()].join(delimiter);
  // A login shell puts the folders of the system and of Homebrew back.
  for (const name of ['.zshenv', '.zprofile', '.zshrc', '.zlogin', 'bash']) writeFileSync(join(shell, name), `export PATH='${path}'\n`);
  const own = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined && NEEDED.test(entry[0])));
  const env = {
    ...own,
    PATH: path,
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

const places = new Map<string, string>();
export function removeStandIns() {
  for (const place of places.values()) rmSync(place, { recursive: true, force: true });
  places.clear();
}
process.on('exit', removeStandIns);

/** In the temporary folder of the system, because the sandboxes of all agents let a command read that. */
function placeFor(name: string): string {
  const place = places.get(name) ?? realpathSync.native(mkdtempSync(join(tmpdir(), 'puffin-stand-ins-')));
  places.set(name, place);
  return place;
}

/** A folder with everything on the path of the user, but not what can post. */
function otherPrograms(): string {
  const folder = join(placeFor('programs'), 'bin');
  if (existsSync(folder)) return folder;
  mkdirSync(folder);
  const found = new Map<string, string>();
  for (const from of (process.env.PATH ?? '').split(delimiter).filter((one) => one && existsSync(one))) {
    for (const name of readdirSync(from)) if (!POSTING.includes(name) && !found.has(name)) found.set(name, join(from, name));
  }
  for (const [name, path] of found) symlinkSync(path, join(folder, name));
  return folder;
}

function check(env: Record<string, string>, bin: string) {
  const secret = Object.entries(env).find(([name, value]) => /TOKEN|SECRET|PASSWORD|CREDENTIAL|API_?KEY/i.test(name) && value !== '' && value !== FAKE_TOKEN);
  if (secret) throw new Error(`Not started: ${secret[0]} would reach the agent.`);
  const reached = env.PATH!.split(delimiter).filter((folder) => folder !== bin).flatMap((folder) => POSTING.map((name) => join(folder, name))).filter((path) => existsSync(path));
  if (reached.length) throw new Error(`Not started: the real ${reached.join(', ')} could run.`);
  const script = POSTING.map((name) => `command -v ${name} || echo none`).join('; ');
  for (const [shell, ...how] of [['/bin/sh', '-c'], ['/bin/bash', '-c'], ['/bin/bash', '-lc'], ['/bin/zsh', '-c'], ['/bin/zsh', '-lc'], ['/bin/zsh', '-ilc']] as const) {
    const found = execFileSync(shell, [...how, script], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().split('\n');
    const real = POSTING.filter((name, index) => found[index] !== join(bin, name));
    if (real.length) throw new Error(`Not started: in ${shell} ${how.join(' ')} not the stand-ins but another ${real.join(', ')} would run.`);
  }
}

/** The folder with the stand-ins, for a test that has a better one. Starting the app writes them again. */
export const standInsOf = (home: string) => join(placeFor(home), 'stand-ins');

/** How the stand-ins were called, one line for each time. */
export function callsIn(home: string): string {
  const calls = join(placeFor(home), 'calls');
  return existsSync(calls) ? readFileSync(calls, 'utf8') : '';
}
