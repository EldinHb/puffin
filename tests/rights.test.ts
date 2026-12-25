import { spawn } from 'node:child_process';
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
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
  writeFileSync(shell, '#!/bin/sh\necho __PUFFIN_ENV__0777\nexec /usr/bin/env -0\n', { mode: 0o755 });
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
