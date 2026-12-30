import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { git as engineGit } from '../src/engine/git.ts';

// Puffin turns off the hooks in git's settings by their event only when it is sure of the git that runs. Else it
// looks up their names before each command.

/** What the engine asked git, and the version that git says it is, when a test decides that. */
const git = vi.hoisted(() => ({ asked: [] as string[], version: null as string | null }));
vi.mock('node:child_process', async (original) => {
  const real = await original<typeof import('node:child_process')>();
  const execFile = (...given: Parameters<typeof real.execFile>) => {
    const [, args, , done] = given as unknown as [string, string[], object, (error: null, stdout: string, stderr: string) => void];
    git.asked.push(args.join(' '));
    if (args[0] !== 'version' || git.version === null) return real.execFile(...given);
    setImmediate(done, null, `git version ${git.version}\n`, '');
    return { stdin: { on: () => {}, end: () => {} } };
  };
  return { ...real, execFile };
});

let folder: string;
let sprung: string;
const own = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: folder, encoding: 'utf8' }).trim();
const timesAsked = (start: string) => git.asked.filter((line) => line.startsWith(start)).length;
const move = (name: string) => engineGit(folder, ['update-ref', `refs/heads/${name}`, 'HEAD']);
/** Another `git` comes first on the PATH, as from a terminal. */
const first = (program: string) => {
  vi.stubEnv('SHLVL', '1');
  vi.stubEnv('PATH', `${program}${delimiter}${process.env.PATH}`);
};

beforeEach(() => {
  folder = mkdtempSync(join(realpathSync.native(tmpdir()), 'puffin-git-newer-'));
  sprung = join(folder, 'sprung');
  const trap = join(folder, 'trap.sh');
  own('init', '-q', '-b', 'main');
  own('commit', '-qm', 'start', '--allow-empty');
  writeFileSync(trap, `#!/bin/sh\necho ran >> '${sprung}'\n`);
  chmodSync(trap, 0o755);
  own('config', 'hook.mine.command', trap);
  own('config', 'hook.mine.event', 'reference-transaction');
  git.asked.length = 0;
  git.version = null;
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true });
});

/** A git of its own in the folder: the program itself, copied. */
function copyOfGit() {
  const program = join(folder, 'git');
  copyFileSync(join(own('--exec-path'), 'git'), program);
  chmodSync(program, 0o755);
  first(folder);
  return program;
}

test('with a git that Puffin does not know, the hooks in the settings are looked up, and stay off; another git is asked again', async () => {
  const program = copyOfGit();
  git.version = '2.99.0';
  await move('one');
  await move('two');
  expect([timesAsked('version'), timesAsked('config --name-only')]).toEqual([1, 2]);
  utimesSync(program, new Date(), new Date(Date.now() - 60_000)); // As after an upgrade.
  await move('three');
  expect(timesAsked('version')).toBe(2);
  expect(existsSync(sprung)).toBe(false);
});

// Git 2.54 and 2.55 have hooks in their settings, and may not turn them off by event.
test.skipIf(/ 2\.5[45]\./.test(execFileSync('git', ['version'], { encoding: 'utf8' })))('with a git that Puffin is sure of, no names are looked up, and the hooks stay off', async () => {
  copyOfGit();
  git.version = '2.56.0';
  await move('one');
  await move('two');
  expect([timesAsked('version'), timesAsked('hook run'), timesAsked('config --name-only')]).toEqual([1, 1, 0]);
  expect(existsSync(sprung)).toBe(false);
  own('update-ref', 'refs/heads/three', 'HEAD'); // The trap itself does work, where git has such hooks.
  expect(existsSync(sprung)).toBe(Number(/ 2\.(\d+)\./.exec(own('version'))![1]) >= 54);
});

test('a git that is a script can be another one in each folder, so it is not trusted with this', async () => {
  const real = execFileSync('/usr/bin/which', ['git'], { encoding: 'utf8' }).trim();
  writeFileSync(join(folder, 'git'), `#!/bin/sh\nexec '${real}' "$@"\n`);
  chmodSync(join(folder, 'git'), 0o755);
  first(folder);
  await move('one');
  await move('two');
  expect([timesAsked('version'), timesAsked('config --name-only')]).toEqual([0, 2]);
  expect(existsSync(sprung)).toBe(false);
});
