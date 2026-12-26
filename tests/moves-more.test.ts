import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { expect, onTestFinished, test } from 'vitest';
import { forEach, withFaults } from './steps.ts';
import { withMoves } from './moves.ts';
import { copy, folder, git, gitIn, problemOf, room, setFolder, write } from './take-project.ts';

// Another branch with a repository inside this one: exactly as git does it. And what is left after a pull or a crash.

const inside = () => join(folder, 'vendor/lib');
/** Main has it, "older" has another commit of it, "none" has none, and "file" has a file there. */
function withRepositoryInside() {
  const lib = join(room, 'lib');
  mkdirSync(lib);
  const inLib = gitIn(lib);
  inLib('init', '-q');
  for (const text of ['1', '2']) {
    write('l', text, lib);
    inLib('add', '.');
    inLib('commit', '-qm', text);
  }
  setFolder(join(room, 'super'));
  onTestFinished(() => rmSync(join(room, 'project'), { recursive: true }));
  mkdirSync(folder);
  git('init', '-qb', 'main');
  write('a.txt', 'a\n');
  git('add', '.');
  git('commit', '-qm', 'start');
  git('-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', lib, 'vendor/lib');
  git('commit', '-qm', 'lib');
  git('switch', '-qc', 'older');
  gitIn(inside())('checkout', '-q', 'HEAD~1');
  write('a.txt', 'older\n');
  git('commit', '-qam', 'older');
  git('switch', '-qc', 'none');
  git('rm', '-q', '--cached', 'vendor/lib');
  git('commit', '-qm', 'none');
  rmSync(inside(), { recursive: true });
  git('switch', '-qc', 'file');
  write('vendor/lib', 'a file\n');
  git('add', '.');
  git('commit', '-qm', 'file');
  git('switch', '-q', 'main');
  gitIn(folder)('-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'update', '--init', '--force');
}
const about = (place = folder) => ({
  status: gitIn(place)('status', '--porcelain=v2', '--branch', '--untracked-files=all'),
  index: gitIn(place)('ls-files', '--stage'),
  files: (readdirSync(place, { recursive: true }) as string[]).filter((one) => !/(^|\/)\.git(\/|$)/.test(one)).sort(),
  text: readFileSync(join(place, 'a.txt'), 'utf8'),
});

test('switching with a repository inside this one is as git does it, whatever goes on in there', { timeout: 120_000 }, async () => {
  withRepositoryInside();
  const states: [string, () => void][] = [
    ['clean', () => {}],
    ['own work in it', () => {
      write('vendor/lib/l', 'mine\n');
      write('vendor/lib/own.txt', 'mine\n');
    }],
    ['another commit in it', () => void gitIn(inside())('checkout', '-q', 'HEAD~1')],
    ['another commit staged', () => {
      gitIn(inside())('checkout', '-q', 'HEAD~1');
      git('add', 'vendor/lib');
    }],
    ['its folder is empty', () => {
      rmSync(inside(), { recursive: true });
      mkdirSync(inside());
    }],
  ];
  const start = folder;
  for (const [name, prepare] of states) for (const [from, to] of [['main', 'older'], ['main', 'none'], ['none', 'main'], ['older', 'main'], ['none', 'file'], ['file', 'main'], ['main', 'file']]) {
    const [ours, theirs] = ['ours', 'gits'].map((who) => join(room, `${who}-${name}-${from}-${to}`.replaceAll(' ', '-')));
    for (const place of [ours!, theirs!]) {
      copy(start, place);
      setFolder(place);
      prepare();
      try {
        git('switch', '-q', from!);
      } catch {
        // It cannot be on that branch in this state.
      }
    }
    if (git('branch', '--show-current') === from) {
      const before = about(ours);
      let isRefused = false;
      try {
        gitIn(theirs!)('switch', '-q', to!);
      } catch {
        isRefused = true;
      }
      // Git deletes what is in there when a file comes in its place. Puffin does not.
      const isFilled = to === 'file' && existsSync(join(ours!, 'vendor/lib')) && readdirSync(join(ours!, 'vendor/lib')).length > 0;
      isRefused ||= isFilled;
      const said = await withMoves(ours!, (moves, id) => problemOf(moves.switchTo(id, to!)));
      expect(said?.message ?? null, `${name}: ${from} to ${to}`).toEqual(isRefused ? expect.stringContaining('Nothing was changed') : null);
      expect(about(ours), `${name}: ${from} to ${to}`).toEqual(isRefused ? before : about(theirs));
    }
    for (const place of [ours!, theirs!]) rmSync(place, { recursive: true });
  }
  setFolder(start);
  // What changed in there is not for a discard here.
  write('vendor/lib/l', 'mine\n');
  expect((await withMoves(folder, (moves, id) => problemOf(moves.discard(id, ['vendor/lib']))))?.message).toBe('vendor/lib is a repository of its own, and what changed is in there. Nothing was changed.');
});

test('after a pull ORIG_HEAD is where the branch was, also when a crash cut it off', async () => {
  const before = git('rev-parse', 'HEAD');
  git('branch', 'theirs');
  git('stash', '-q', '--include-untracked');
  git('switch', '-q', 'theirs');
  write('theirs.txt', 'x\n');
  git('add', '.');
  git('commit', '-qm', 'theirs');
  const theirs = git('rev-parse', 'HEAD');
  git('switch', '-q', 'main');
  const home = join(room, 'home-pull');
  await withMoves(folder, (moves, id) => withFaults({ onStep: (name) => (name === 'after rename' && existsSync(join(folder, 'theirs.txt')) ? 'die' : undefined) }, () => moves.goTo(id, theirs, null, 'origin/main').catch(() => {})), home);
  await withMoves(folder, () => Promise.resolve(), home);
  expect([git('rev-parse', 'HEAD'), git('rev-parse', 'ORIG_HEAD')]).toEqual([theirs, before]);
  git('reset', '-q', '--hard', before);
  git('update-ref', '-d', 'ORIG_HEAD');
  await withMoves(folder, (moves, id) => moves.goTo(id, theirs, null, 'origin/main'));
  expect(git('rev-parse', 'ORIG_HEAD')).toBe(before);
});

test('a discard that was cut off and finished by the next engine can still be brought back', { timeout: 600_000 }, async () => {
  const mine = readFileSync(join(folder, 'mine-both.txt'), 'utf8');
  const { count } = (await (async () => {
    const place = join(room, 'counting');
    copy(folder, place);
    return withMoves(place, (moves, id) => withFaults({}, () => moves.discard(id, ['mine-both.txt', 'mine-staged.txt'])));
  })()).faults;
  const seen = { finished: 0, never: 0 };
  const start = folder;
  await forEach(Math.ceil(count), async (number) => {
    const at = number;
    const place = join(room, `cut-${at}`);
    copy(start, place);
    const home = join(room, `home-cut-${at}`);
    await withMoves(place, (moves, id) => withFaults({ at }, () => moves.discard(id, ['mine-both.txt', 'mine-staged.txt']).catch(() => {})), home);
    await withMoves(place, async (moves, id, store) => {
      expect(store.settings('moving:'), `step ${at}`).toEqual([]);
      const isDone = readFileSync(join(place, 'mine-both.txt'), 'utf8') !== mine;
      const found = moves.discarded(id);
      expect(found?.files ?? null, `step ${at}`).toEqual(isDone ? ['mine-both.txt', 'mine-staged.txt'] : null);
      seen[isDone ? 'finished' : 'never']++;
      if (!found) return;
      await moves.bringBack(id, found.undo);
      expect([readFileSync(join(place, 'mine-both.txt'), 'utf8'), moves.discarded(id)], `step ${at}`).toEqual([mine, null]);
    }, home);
    rmSync(place, { recursive: true });
  });
  expect(Math.min(seen.finished, seen.never), JSON.stringify(seen)).toBeGreaterThan(0);
});
