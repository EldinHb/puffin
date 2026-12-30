import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { shellEnv } from '../src/engine/shell-env.ts';
import { doTake, undoing } from '../src/engine/take.ts';
import { eventually } from './engine-client.ts';
import { commits, folder, git, room, take, write } from './take-project.ts';

// Who may read, change and run a file: the files of the user as in their own terminal, those of Puffin nobody else.
// tests/real/scripted.spec.ts has the same with the whole app and a real agent.

const rights = (path: string) => (lstatSync(path).mode & 0o777).toString(8);
const of = (...paths: string[]) => paths.map((path) => rights(join(folder, path)));
const own = process.umask();
afterEach(() => {
  process.umask(own);
  vi.unstubAllEnvs();
});

/** What a commit on top of `main` changes, while the folder stays as it is. */
function work(paths: string[], change: () => void) {
  const from = git('rev-parse', 'HEAD');
  change();
  git('add', '-A', ...paths);
  git('commit', '-qm', 'more work', '--', ...paths);
  const to = git('rev-parse', 'HEAD');
  return { from, to, repositoryId: 'r', repository: folder, branch: 'main' };
}

describe.each([
  { umask: 0o022, file: '644', program: '755', place: '755' },
  { umask: 0o002, file: '664', program: '775', place: '775' },
])('with umask $umask', ({ umask, file, program, place }) => {
  test('Accept gives new files the rights of the user, and a file that is there keeps its own, also after undoing', async () => {
    process.umask(umask);
    write('tool.sh', 'echo 1\n');
    write('fresh/keep', '');
    git('add', 'tool.sh', 'fresh');
    git('commit', '-qm', 'before', '--', 'tool.sh', 'fresh');
    const then = work(['changed.txt', 'deep', 'fresh', 'tool.sh'], () => {
      write('changed.txt', 'new text\n');
      write('fresh/deep/one.txt', 'new\n');
      write('fresh/run.sh', 'new\n');
      chmodSync(join(folder, 'fresh/run.sh'), 0o755);
      rmSync(join(folder, 'deep/in/deleted.txt'));
      chmodSync(join(folder, 'tool.sh'), 0o755);
    });
    git('checkout', '-q', '-B', 'main', then.from);
    // As the user has them, and git does not say anything about that.
    chmodSync(join(folder, 'changed.txt'), 0o640);
    chmodSync(join(folder, 'tool.sh'), 0o640);
    chmodSync(join(folder, 'deep/in/deleted.txt'), 0o600);
    await doTake(then);
    expect(of('changed.txt', 'tool.sh', 'fresh/deep', 'fresh/deep/one.txt', 'fresh/run.sh')).toEqual(['640', '750', place, file, program]);
    await doTake(undoing(then));
    expect(of('changed.txt', 'tool.sh', 'deep/in/deleted.txt')).toEqual(['640', '640', '600']);
    expect(git('rev-parse', 'HEAD')).toBe(then.from);
  });

  /** `swap` becomes a folder, `linked` a link, and three closed folders go: one becomes a file, and one gets other files. */
  function closed() {
    for (const path of ['c/swap', 'c/linked', 'c/shut/deep/only.txt', 'c/turns/x.txt', 'c/fills/old.txt']) write(path, `${path}\n`);
    const paths = ['c/swap', 'c/linked', 'c/shut', 'c/turns', 'c/fills'];
    git('add', 'c');
    git('commit', '-qm', 'before', '--', 'c');
    const from = git('rev-parse', 'HEAD');
      for (const path of paths) rmSync(join(folder, path), { recursive: true });
      write('c/swap/inside.txt', 'now a folder\n');
      symlinkSync('../changed.txt', join(folder, 'c/linked'));
      write('c/turns', 'now a file\n');
      write('c/fills/new.txt', 'new\n');
    // Git cannot commit only a part of the index when a file becomes a folder in it.
    const env = { ...process.env, GIT_INDEX_FILE: join(room, 'closed-index') };
    const inIndex = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: folder, env, encoding: 'utf8' }).trim();
    inIndex('read-tree', from);
    inIndex('add', '-A', 'c');
    const then = { from, to: inIndex('commit-tree', inIndex('write-tree'), '-p', from, '-m', 'more work'), repositoryId: 'r', repository: folder, branch: 'main' };
    rmSync(join(folder, 'c'), { recursive: true });
    git('checkout', '-q', from, '--', 'c');
    for (const path of ['c/swap', 'c/linked', 'c/shut/deep/only.txt', 'c/turns/x.txt', 'c/fills/old.txt']) chmodSync(join(folder, path), 0o600);
    for (const path of ['c/shut', 'c/shut/deep', 'c/turns', 'c/fills']) chmodSync(join(folder, path), 0o700);
    return { then, now: () => of('c/swap', 'c/linked', 'c/shut/deep/only.txt', 'c/turns/x.txt', 'c/fills/old.txt', 'c/shut', 'c/shut/deep', 'c/turns', 'c/fills') };
  }
  const CLOSED = ['600', '600', '600', '600', '600', '700', '700', '700', '700'];

  test('what an Accept takes away comes back as closed as it was: files, also from under a folder or a link, and folders', async () => {
    process.umask(umask);
    const { then, now } = closed();
    await doTake(then);
    // Its files all went, and others came.
    expect(of('c/fills', 'c/fills/new.txt')).toEqual(['700', file]);
    await doTake(undoing(then));
    expect(now()).toEqual(CLOSED);
  });

  test('the rights are stored before the first change, so a crash right after the last one loses none', async () => {
    process.umask(umask);
    const { then, now } = closed();
    const stored: string[] = [];
    await doTake(then, [], () => {
      expect([now(), git('rev-parse', 'HEAD')]).toEqual([CLOSED, then.from]);
      stored.push(JSON.stringify(then));
    });
    expect(stored).toHaveLength(1);
    // The next engine has only that.
    await doTake(undoing(JSON.parse(stored[0]!) as typeof then));
    expect(now()).toEqual(CLOSED);
  });

  test('when an Accept breaks off and puts everything back, that is as closed as it was', async () => {
    process.umask(umask);
    const { then, now } = closed();
    // The last step before the index: git's lock is not ours any more.
    const spoil = () => {
      rmSync(join(folder, '.git/index.lock'), { force: true });
      writeFileSync(join(folder, '.git/index.lock'), 'of someone else');
    };
    await expect(doTake(then, [], spoil)).rejects.toThrow();
    rmSync(join(folder, '.git/index.lock'), { force: true });
    expect([now(), git('rev-parse', 'HEAD')]).toEqual([CLOSED, then.from]);
  });

  test('a file that others may change, or only the user may read, stays so', async () => {
    process.umask(umask);
    for (const mode of [0o664, 0o600, 0o666]) {
      const then = work(['changed.txt'], () => write('changed.txt', `text ${mode}\n`));
      git('checkout', '-q', '-B', 'main', then.from);
      chmodSync(join(folder, 'changed.txt'), mode);
      await doTake(then);
      expect(of('changed.txt')).toEqual([mode.toString(8)]);
      expect(readFileSync(join(folder, 'changed.txt'), 'utf8')).toBe(`text ${mode}\n`);
    }
  });

  test('the umask of the terminal holds for the engine and what it starts', async () => {
    const shell = join(room, `shell-${umask}`);
    writeFileSync(shell, `#!/bin/sh\numask ${umask.toString(8).padStart(3, '0')}\necho hello from a profile\nexec /bin/sh -c "$2"\n`, { mode: 0o755 });
    process.umask(0o077);
    vi.stubEnv('SHLVL', undefined);
    vi.stubEnv('SHELL', shell);
    vi.stubEnv('OF_THE_TERMINAL', 'yes');
    vi.resetModules();
    const { shellEnv: fresh } = (await import('../src/engine/shell-env.ts')) as { shellEnv: typeof shellEnv };
    expect(await fresh()).toMatchObject({ OF_THE_TERMINAL: 'yes' });
    expect(process.umask()).toBe(umask);
  });

  test('everything in the data folder is for the user only, also when it was open to others', async () => {
    const home = realpathSync.native(mkdtempSync(join(tmpdir(), 'puffin-data-')));
    const data = join(home, 'data');
    const inside = () => Object.fromEntries(readdirSync(data).map((name) => [name, rights(join(data, name))]));
    const run = async (check: () => void) => {
      const engine = spawn(process.execPath, ['--experimental-transform-types', '--import', 'data:text/javascript,globalThis.__BUILD__="test"', 'src/engine/main.ts', data, join(data, 'engine.sock'), 'fake'], { stdio: 'ignore' });
      const ended = new Promise((resolve) => engine.once('exit', resolve));
      try {
        await eventually(() => expect(readFileSync(join(data, 'engine.pid'), 'utf8')).toBe(String(engine.pid)));
        await eventually(() => expect(existsSync(join(data, 'engine.sock'))).toBe(true)); // Then it is ready.
        check();
      } finally {
        engine.kill();
        await ended;
      }
    };
    const checkAll = () => {
      expect(rights(data)).toBe('700');
      const all = inside();
      expect(Object.keys(all)).toEqual(expect.arrayContaining(['engine.key', 'engine.lock', 'engine.pid', 'engine.sock', 'puffin.db', 'puffin.db-shm', 'puffin.db-wal']));
      expect(Object.entries(all).filter(([, mode]) => !mode.endsWith('00'))).toEqual([]);
    };
    process.umask(umask);
    try {
      await run(checkAll);
      // As an older version could have left it.
      writeFileSync(join(data, 'engine.log'), 'old\n');
      mkdirSync(join(data, 'kept'));
      mkdirSync(`${data}-copies/one`, { recursive: true });
      for (const name of readdirSync(data)) if (name !== 'engine.key') chmodSync(join(data, name), name === 'kept' ? 0o755 : 0o644);
      chmodSync(data, 0o755);
      await run(() => {
        checkAll();
        expect([rights(`${data}-copies`), rights(`${data}-copies/one`)]).toEqual(['700', '700']);
      });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

test('a umask that closes our own files to ourselves is not used', async () => {
  const shell = join(room, 'odd-shell');
  writeFileSync(shell, `#!/bin/sh\nexec /bin/sh -c "umask() { echo 0777; }; $2"\n`, { mode: 0o755 });
  process.umask(0o022);
  vi.stubEnv('SHLVL', undefined);
  vi.stubEnv('SHELL', shell);
  vi.resetModules();
  const { shellEnv: fresh } = (await import('../src/engine/shell-env.ts')) as { shellEnv: typeof shellEnv };
  await fresh();
  expect(process.umask()).toBe(0o022);
});

test('the work of the template arrives with the rights that a terminal gives', async () => {
  process.umask(0o022);
  await doTake(take(commits));
  expect(of('becomes-file', 'becomes-folder', 'becomes-folder/inside.txt')).toEqual(['644', '755', '644']);
});

test.each([
  { says: 'nothing', does: ':' },
  { says: 'something else', does: 'echo u=rwx,g=rx,o=rx' },
])('a shell that prints $says for the umask keeps all its variables', async ({ does }) => {
  const shell = join(room, 'no-umask-shell');
  // The first variable has a line end, and what is before it would look like the umask.
  writeFileSync(shell, `#!/bin/sh\nexec /usr/bin/env -i FIRST="$(printf 'one\ntwo')" PATH="$PATH" LAST=yes /bin/sh -c "umask() { ${does}; }; $2"\n`, { mode: 0o755 });
  process.umask(0o022);
  vi.stubEnv('SHLVL', undefined);
  vi.stubEnv('SHELL', shell);
  vi.resetModules();
  const { shellEnv: fresh } = (await import('../src/engine/shell-env.ts')) as { shellEnv: typeof shellEnv };
  expect(await fresh()).toMatchObject({ FIRST: 'one\ntwo', PATH: process.env.PATH, LAST: 'yes' });
  expect(process.umask()).toBe(0o022);
});
