import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { describePush, planPush, push, type PushPlan, type PushRequest } from '../src/engine/push.ts';

// Only to bare repositories beside the project. Not in the system's temporary folder: that is refused.

let base: string;
let project: string;
let remote: string;
const run = (folder: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: folder, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const git = (...args: string[]) => run(project, ...args);
const refs = (folder = remote) => run(folder, 'for-each-ref', '--format=%(refname) %(objectname)').split('\n').filter(Boolean);
const commit = (message: string) => {
  git('commit', '-q', '--allow-empty', '-m', message);
  return git('rev-parse', 'HEAD');
};
const plain: PushRequest = { branch: null, remote: null, force: false };
const go = (plan: PushPlan, request = plain) => push(plan, request, new AbortController().signal);
const plan = async (request = plain) => (await planPush(project, request))!;

beforeEach(() => {
  const place = join(import.meta.dirname, '../.test-work');
  mkdirSync(place, { recursive: true });
  base = realpathSync.native(mkdtempSync(join(place, 'push-')));
  project = join(base, 'project');
  remote = join(base, 'remote.git');
  execFileSync('git', ['init', '-q', '-b', 'main', project]);
  execFileSync('git', ['init', '-q', '--bare', remote]);
  git('remote', 'add', 'origin', remote);
  commit('first');
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

test('it shows the real address, branch and commits, and pushes only that branch', async () => {
  git('tag', 'v1');
  git('branch', 'other');
  git('update-ref', 'refs/puffin/checkpoints/x', 'HEAD');
  git('config', 'push.followTags', 'true');
  git('config', 'remote.origin.mirror', 'true');
  const second = commit('second');
  const first = await plan();
  expect(first).toMatchObject({ address: remote, branch: 'main', commit: second, base: null, adds: { count: 2 }, removes: { count: 0 } });
  const { title, detail } = describePush(first);
  expect(title).toBe('Push to a remote');
  for (const part of [remote, 'main', second, 'first', 'second']) expect(detail).toContain(part);
  await go(first);
  expect(refs()).toEqual([`refs/heads/main ${second}`]);
  expect(await planPush(project, plain)).toBeNull();

  const third = commit('third');
  expect(await plan()).toMatchObject({ base: second, adds: { count: 1, titles: [expect.stringContaining('third') as string] } });
  await go(await plan());
  expect(refs()).toEqual([`refs/heads/main ${third}`]);
});

test('it says that a message of a commit has something like a key', async () => {
  expect(describePush(await plan()).detail).not.toContain('looks like a key');
  commit(`Use ghp_${'q7Zr'.repeat(9)}`);
  commit('last');
  expect(describePush(await plan()).detail).toContain('A commit message has something that looks like a key');
});

test('what changed after it was shown is not pushed', async () => {
  const shown = await plan();
  const elsewhere = join(base, 'elsewhere.git');
  execFileSync('git', ['init', '-q', '--bare', elsewhere]);
  git('remote', 'set-url', '--push', 'origin', elsewhere);
  await expect(go(shown)).rejects.toThrow('Nothing was pushed');
  expect((await plan()).address).toBe(elsewhere);
  git('config', '--unset', 'remote.origin.pushurl');
  git('config', `url.${elsewhere}.pushInsteadOf`, remote);
  expect((await plan()).address).toBe(elsewhere);
  await expect(go(shown)).rejects.toThrow('Nothing was pushed');
  git('config', '--unset', `url.${elsewhere}.pushInsteadOf`);
  commit('more');
  await expect(go(shown)).rejects.toThrow('Nothing was pushed');
  expect([...refs(), ...refs(elsewhere)]).toEqual([]);
});

test('commits of others are only overwritten after a question that says so', async () => {
  await go(await plan());
  const lost = commit('theirs');
  await go(await plan());
  git('reset', '-q', '--hard', 'HEAD~1');
  const mine = commit('mine');
  await expect(planPush(project, plain)).rejects.toThrow('has commits that yours does not have');
  const force = { ...plain, force: true };
  const shown = await plan(force);
  expect(describePush(shown)).toMatchObject({ title: 'Overwrite a branch on the remote', detail: expect.stringMatching(/LOSES \(1\):\n.*theirs/) as string });
  expect(describePush(shown).reason).toContain('1 commit disappears from');
  const more = { ...shown, removes: { count: 32, titles: Array<string>(31).fill('x') } };
  expect(describePush(more).reason).toContain('32 commits disappear from');
  expect(describePush(more).detail).toContain('… and 1 older one\n');
  expect(refs()).toEqual([`refs/heads/main ${lost}`]);

  // Someone else pushed meanwhile, which this computer does not know.
  const unseen = run(remote, 'commit-tree', `${lost}^{tree}`, '-p', lost, '-m', 'unseen');
  run(remote, 'update-ref', 'refs/heads/main', unseen);
  await expect(go(shown, force)).rejects.toThrow('other commits than this computer knows');
  run(remote, 'update-ref', 'refs/heads/main', lost);
  await go(shown, force);
  expect(refs()).toEqual([`refs/heads/main ${mine}`]);
});

test('no hook or program of the project runs', async () => {
  const trap = join(project, 'trap.sh');
  const sprung = join(base, 'sprung');
  writeFileSync(trap, `#!/bin/sh\necho "$0" >> '${sprung}'\n`);
  chmodSync(trap, 0o755);
  for (const hook of ['pre-push', 'reference-transaction']) execFileSync('cp', [trap, join(project, '.git/hooks', hook)]);
  git('config', 'remote.origin.receivepack', trap);
  git('config', 'core.sshCommand', trap);
  git('config', 'credential.helper', trap);
  rmSync(sprung, { force: true });
  await go(await plan());
  expect(refs()).toHaveLength(1);
  expect(existsSync(sprung)).toBe(false);
});

test('strange addresses and names are refused, and a password is not shown', async () => {
  const inside = join(project, 'inside.git');
  execFileSync('git', ['init', '-q', '--bare', inside]);
  for (const address of [`ext::sh -c x`, inside, join(tmpdir(), 'x.git'), 'http://example.invalid/x.git', 'git://example.invalid/x']) {
    git('remote', 'set-url', 'origin', address);
    await expect(planPush(project, plain), address).rejects.toMatchObject({ problem: { code: 'invalid' } });
  }
  git('remote', 'set-url', 'origin', 'https://me:hunter2@example.invalid/x.git');
  expect(describePush(await plan()).detail).toContain('To: https://•••@example.invalid/x.git');
  expect(describePush(await plan()).detail).not.toContain('hunter2');
  git('remote', 'set-url', 'origin', 'git@example.invalid:me/x.git');
  expect((await plan()).address).toBe('git@example.invalid:me/x.git');
  for (const branch of ['--mirror', 'refs/puffin/checkpoints/x', '+main', 'main:other', 'nope']) {
    await expect(planPush(project, { ...plain, branch }), branch).rejects.toThrow('There is no branch');
  }
  git('remote', 'set-url', '--add', '--push', 'origin', remote);
  git('remote', 'set-url', '--add', '--push', 'origin', join(base, 'b.git'));
  await expect(planPush(project, plain)).rejects.toThrow('several addresses');
});

test('the question says when a pre-push hook will not run', async () => {
  const hook = join(project, '.git/hooks/pre-push');
  expect(describePush(await plan()).detail).not.toContain('hook');
  writeFileSync(hook, '#!/bin/sh\ncommand -v git-lfs >/dev/null 2>&1 || { exit 2; }\ngit lfs pre-push "$@"\n', { mode: 0o755 });
  expect(describePush(await plan()).detail).not.toContain('hook'); // Puffin does what this one does.
  writeFileSync(hook, '#!/bin/sh\nnpm test\n');
  expect(describePush(await plan()).detail).toContain('pre-push hook of this project does NOT run');
  rmSync(hook);
  mkdirSync(join(project, '.husky'));
  writeFileSync(join(project, '.husky/pre-push'), 'npm test\n', { mode: 0o755 });
  git('config', 'core.hooksPath', '.husky');
  expect(describePush(await plan()).detail).toContain('does NOT run');
});

/** Commits a pointer, with its content where git-lfs keeps it. */
function largeFile(name: string, content: string, isThere = true) {
  const oid = createHash('sha256').update(content).digest('hex');
  writeFileSync(join(project, name), `version https://git-lfs.github.com/spec/v1\noid sha256:${oid}\nsize ${content.length}\n`);
  git('add', name);
  commit(`add ${name}`);
  const at = join(project, '.git/lfs/objects', oid.slice(0, 2), oid.slice(2, 4));
  if (isThere) {
    mkdirSync(at, { recursive: true });
    writeFileSync(join(at, oid), content);
  }
  return oid;
}

describe('large files', () => {
  const path = process.env.PATH;
  const isInstalled = spawnSync('git', ['lfs', 'version']).status === 0;
  afterEach(() => (process.env.PATH = path));

  /** Takes the place of git-lfs: writes down what it is asked, or fails. */
  function standIn(exit = 0) {
    const bin = join(base, 'bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'git-lfs'), `#!/bin/sh\n[ "$1" = version ] && exit 0\necho "$@" >> '${base}/asked'\n[ -z "$GIT_DIR" ] || echo "GIT_DIR is set" >> '${base}/asked'\ngit --git-dir='${remote}' for-each-ref >> '${base}/asked'\nexit ${exit}\n`, { mode: 0o755 });
    process.env.PATH = `${bin}:${path}`;
  }

  test('are shown and uploaded before the commits, once', async () => {
    standIn();
    const one = largeFile('big.bin', 'x'.repeat(1500));
    const two = largeFile('other.bin', 'y');
    largeFile('copy.bin', 'y');
    const shown = await plan();
    expect(describePush(shown).detail).toContain('Large files (LFS) that go along (2, together 2 kB):\n  big.bin (2 kB)\n');
    expect(describePush(shown).detail).toContain('(1 byte)');
    await go(shown);
    expect(readFileSync(join(base, 'asked'), 'utf8')).toMatch(new RegExp(`^push --object-id puffin-[\\w-]+ ${one} ${two}\n$`));
    expect(refs()).toHaveLength(1);
    commit('nothing large');
    expect((await plan()).largeFiles).toEqual([]);
  });

  test('that cannot be uploaded stop the push', async () => {
    standIn(1);
    largeFile('big.bin', 'x');
    await expect(go(await plan())).rejects.toThrow('could not be uploaded, so nothing was pushed');
    expect(refs()).toEqual([]);
  });

  test('are a clear refusal when git-lfs, the file or the same address is missing', async () => {
    const without = join(base, 'only-git');
    mkdirSync(without);
    for (const name of ['git', 'sh']) symlinkSync(execFileSync('/usr/bin/which', [name], { encoding: 'utf8' }).trim(), join(without, name));
    largeFile('big.bin', 'x');
    process.env.PATH = without;
    await expect(planPush(project, plain)).rejects.toMatchObject({ message: expect.stringMatching(/a large file in LFS, such as big.bin.*git-lfs.*not installed/) as string });
    git('config', 'alias.lfs', `!touch '${base}/sprung'`); // Git would take this instead of the program.
    await expect(planPush(project, plain)).rejects.toThrow('not installed');
    expect(existsSync(join(base, 'sprung'))).toBe(false);
    process.env.PATH = path;
    standIn();
    const elsewhere = mkdtempSync(join(tmpdir(), 'puffin-lfs-'));
    git('config', 'lfs.storage', elsewhere);
    await expect(planPush(project, plain)).rejects.toThrow('kept outside');
    rmSync(elsewhere, { recursive: true });
    git('config', '--unset', 'lfs.storage');
    git('config', 'lfs.url', 'https://elsewhere.invalid/lfs');
    await expect(planPush(project, plain)).rejects.toThrow('another address');
    git('config', 'lfs.url', `${remote}/info/lfs`);
    await plan();
    git('config', '--unset', 'lfs.url');
    writeFileSync(join(project, '.lfsconfig'), '[lfs]\nurl = https://elsewhere.invalid/lfs\n');
    await expect(planPush(project, plain)).rejects.toThrow('another address');
    rmSync(join(project, '.lfsconfig'));
    largeFile('gone.bin', 'z', false);
    await expect(planPush(project, plain)).rejects.toThrow('2 large files in LFS, such as big.bin. The content of gone.bin is not on this computer');
  });

  test.skipIf(!isInstalled)('arrive with the real git-lfs', async () => {
    const oid = largeFile('big.bin', 'real content');
    await go(await plan());
    expect(readFileSync(join(remote, 'lfs/objects', oid.slice(0, 2), oid.slice(2, 4), oid), 'utf8')).toBe('real content');
    const copy = join(base, 'copy');
    execFileSync('git', ['-c', 'filter.lfs.smudge=git-lfs smudge -- %f', '-c', 'filter.lfs.required=true', 'clone', '-q', '-b', 'main', remote, copy]);
    run(copy, 'lfs', 'fetch');
    run(copy, 'lfs', 'fsck');
  });
});
