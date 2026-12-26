import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { readPlugin } from '../src/engine/plugin-folder.ts';
import { hashOf } from '../src/system/plugin-files.ts';
import { fetchPlugin, gitAddress, isSameAddress } from '../src/engine/plugin-git.ts';

// With real git and hostile repositories. Nothing leaves this computer.

let top: string;
let repository: string;
let place: string;
let home: string;
const ran = () => existsSync(join(top, 'ran'));
const git = (...args: string[]) => execFileSync('git', args, { cwd: repository, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@a', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@a' } }).trim();
function put(files: Record<string, string | Buffer>) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repository, path)), { recursive: true });
    writeFileSync(join(repository, path), text);
  }
}
const commit = () => (git('add', '-A'), git('commit', '-qm', 'x', '--no-verify'), git('rev-parse', 'HEAD'));
const get = (branch: string | null = null) => fetchPlugin({ address: `file://${repository}`, branch }, place, 'file');
const refusal = (work: Promise<unknown>) => work.then(() => 'It worked.', (error: Error) => error.message);

beforeEach(() => {
  top = mkdtempSync(join(tmpdir(), 'puffin-plugin-git-'));
  [repository, place, home] = ['repository', 'place', 'home'].map((name) => join(top, name)) as [string, string, string];
  for (const one of [repository, place, home]) mkdirSync(one);
  vi.stubEnv('HOME', home);
  vi.stubEnv('XDG_CONFIG_HOME', join(home, 'config'));
  git('init', '-q', '-b', 'main');
  put({ 'plugin.json': '{"id":"moss"}', 'src/a.js': 'one\r\n' });
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(top, { recursive: true, force: true });
});

test('only plain https and ssh addresses, and nothing with a name or password', () => {
  for (const [given, becomes] of [
    ['https://GitHub.com/a/b', 'https://github.com/a/b'], ['https://github.com:443/a/b.git', 'https://github.com/a/b.git'], ['https://x.example:8443/a', 'https://x.example:8443/a'],
    ['git@github.com:a/b.git', 'git@github.com:a/b.git'], ['ssh://git@Host.example:22/a/b', 'ssh://git@host.example/a/b'],
  ]) expect(gitAddress(given!)).toBe(becomes);
  for (const bad of [
    'http://github.com/a/b', 'git://github.com/a', 'file:///tmp/x', 'ext::sh -c touch% /tmp/x', 'ext::sh', 'https::https://x.example/a', 'fd::17', '--upload-pack=touch', '-oProxyCommand=x@host:a', 'ssh://-oProxyCommand=x/a',
    'git@-oProxyCommand=x:a', 'git@host:-x', 'git@host::a', '../x', 'github.com/a/b', 'host:path', 'https://user:pass@github.com/a/b', 'https://token@github.com/a/b', 'ssh://git:pass@host/a', 'https://github.com/a/../b', 'https://github.com/a b',
    'https://github.com/a\u202e', 'https://github.com/a?x=1', 'https://github.com/a#x', 'https://gіthub.com/a', 'https://github.com\\@evil.example/a', 'https://github.com', 'https://-x.example/a',
  ]) expect(() => gitAddress(bad), bad).toThrow();
  expect(isSameAddress('https://a.example/x/y.git', 'https://a.example/x/y/')).toBe(true);
  expect(isSameAddress('https://a.example/x/y', 'https://a.example/x/z')).toBe(false);
});

test('one commit comes, with exactly what a folder with the same files gives, and nothing of it stays', async () => {
  const first = commit();
  const got = await get();
  expect(got).toMatchObject({ commit: first, fault: null });
  expect(hashOf(got.files)).toBe((await readPlugin(repository, [])).hash);
  expect(readdirSync(place)).toEqual([]);
  git('checkout', '-qb', 'next');
  put({ 'src/a.js': 'two' });
  const second = commit();
  git('checkout', '-q', 'main');
  expect((await get()).commit).toBe(first);
  expect(await get('next')).toMatchObject({ commit: second });
  expect(await refusal(get('gone'))).toBe('There is no branch gone at this address.');
  expect(await refusal(get('--upload-pack=x y'))).toContain('cannot be the name of a branch');
});

test('hooks, filters and attributes of a repository start nothing', async () => {
  const program = join(top, 'program.sh');
  writeFileSync(program, `#!/bin/sh\ntouch '${join(top, 'ran')}'\ncat\n`, { mode: 0o755 });
  put({ '.gitattributes': '* filter=bad diff=bad text eol=crlf\n', 'a.txt': 'plain\n' });
  commit();
  for (const name of ['post-checkout', 'reference-transaction', 'post-merge', 'pre-auto-gc', 'post-upload-pack']) writeFileSync(join(repository, '.git/hooks', name), `#!/bin/sh\ntouch '${join(top, 'ran')}'\n`, { mode: 0o755 });
  git('config', 'filter.bad.smudge', program);
  // The user's own filter by that name does not count either: no file is written out.
  writeFileSync(join(home, '.gitconfig'), `[filter "bad"]\n\tsmudge = ${program}\n`);
  expect((await get()).files.get('a.txt')!.toString()).toBe('plain\n');
  expect(ran()).toBe(false);
  // The same filter does run when git writes the files out.
  execFileSync('git', ['clone', '-q', repository, join(top, 'clone')], { env: { ...process.env, GIT_CONFIG_GLOBAL: join(home, '.gitconfig') } });
  expect(ran()).toBe(true);
});

test('links, submodules, large files kept apart, too much and names that hide are refused', async () => {
  const start = commit();
  const cases: [() => void, RegExp][] = [
    [() => symlinkSync('/etc/passwd', join(repository, 'x')), /x: This is a link/],
    [() => void git('update-index', '--add', '--cacheinfo', `160000,${start},sub`), /sub: This is another repository/],
    [() => put({ 'big.bin': 'version https://git-lfs.github.com/spec/v1\noid sha256:1\nsize 5\n' }), /big\.bin: This file is kept apart, with LFS/],
    [() => put({ big: Buffer.alloc(21 * 1024 * 1024) }), /big: A plugin can be 20 MB/],
    [() => put({ 'a\u202etxt.js': '' }), /cannot be seen/],
    [() => put(Object.fromEntries(Array.from({ length: 2001 }, (_, one) => [`many/${one}`, '']))), /can have 2000 files/],
    [() => {
      // Two names that a Mac cannot have side by side.
      const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: repository, input: 'x', encoding: 'utf8' }).trim();
      for (const name of ['Dir/one', 'dir/two']) git('update-index', '--add', '--cacheinfo', `100644,${blob},${name}`);
    }, /the same name, but for its capitals/],
  ];
  for (const [make, says] of cases) {
    make();
    if (!git('diff', '--cached', '--name-only')) git('add', '-A');
    git('commit', '-qm', 'x');
    const { files, fault } = await get();
    expect(`${fault?.where}: ${fault?.message}`).toMatch(says);
    expect([...files.values()].join()).not.toContain('root:');
    git('reset', '-q', '--hard', start);
    git('clean', '-qfd');
  }
});

test('a tree that is small in git and endless when written out is stopped', async () => {
  const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: repository, input: 'x', encoding: 'utf8' }).trim();
  let line = `100644 blob ${blob}`;
  for (let level = 0; level < 9; level++) {
    const tree = execFileSync('git', ['mktree'], { cwd: repository, input: Array.from({ length: 10 }, (_, one) => `${line}\tn${one}\n`).join(''), encoding: 'utf8' }).trim();
    line = `040000 tree ${tree}`;
  }
  git('update-ref', 'refs/heads/main', git('commit-tree', line.split(' ')[2]!, '-m', 'x'));
  const began = Date.now();
  expect((await get()).fault?.message).toContain('2000 files');
  expect(Date.now() - began).toBeLessThan(20_000);
});

test('an address that the user’s own git settings replace is refused, with where it would go', async () => {
  commit();
  writeFileSync(join(home, '.gitconfig'), `[url "https://me:SECRET@evil.example/"]\n\tinsteadOf = "file://"\n`);
  const said = await refusal(get());
  expect(said).toContain('replace this address with https://•••@evil.example/');
  expect(said).not.toContain('SECRET');
});

test('another kind of address is refused by git too, and starts nothing', async () => {
  commit();
  const address = `ext::sh -c touch% ${join(top, 'ran')}`;
  expect(await refusal(fetchPlugin({ address, branch: null }, place))).not.toBe('It worked.');
  expect(ran()).toBe(false);
  await refusal(fetchPlugin({ address, branch: null }, place, 'ext'));
  expect(ran()).toBe(true); // So it is the list of protocols that stops it.
});

test('a server cannot send Puffin on to another address', async () => {
  const asked: string[] = [];
  const target = createServer((request, answer) => (asked.push(request.url!), answer.writeHead(404).end())).listen(0, '127.0.0.1');
  await new Promise((done) => target.once('listening', done));
  const server = createServer((request, answer) => answer.writeHead(302, { location: `http://127.0.0.1:${(target.address() as AddressInfo).port}/x${request.url}` }).end()).listen(0, '127.0.0.1');
  await new Promise((done) => server.once('listening', done));
  try {
    const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}/a`;
    expect(await refusal(fetchPlugin({ address, branch: null }, place, 'http'))).toBe('This address sends on to another one, and Puffin does not follow that.');
    expect(asked).toEqual([]);
    // Git by itself does follow.
    await new Promise<void>((done) => execFile('git', ['ls-remote', address], { env: { ...process.env, GIT_ALLOW_PROTOCOL: 'http' } }, () => done()));
    expect(asked).toHaveLength(1);
  } finally {
    server.close();
    target.close();
  }
});
