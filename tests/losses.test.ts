import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vitest';
import { forEach, withFaults } from './steps.ts';
import { AwayError, checkTake, doTake, lateSaves, lockIndex, stateOfTake, tidyGuards, TornError, undoing, type Saved, type Take } from '../src/engine/take.ts';
import { all, commits, copy, filesOf, folder, git, gitIn, problemOf, room, take, template, write } from './take-project.ts';

// Ways in which an Accept once lost work of the user. Each of these did, before Accept moved files aside.

/** A commit on top of main with this change, while the folder stays at main. */
function work(change: () => void): { from: string; to: string } {
  git('stash', '-qu');
  const from = git('rev-parse', 'HEAD');
  change();
  git('add', '-A');
  git('commit', '-qm', 'work');
  const to = git('rev-parse', 'HEAD');
  git('reset', '-q', '--hard', from);
  git('stash', 'pop', '-q', '--index');
  return { from, to };
}
const kept = (place = folder) => {
  const at = join(place, '.git/puffin-kept');
  return existsSync(at) ? Object.values(filesOf(at)).join('\n') : '';
};
/** Does this once, right after the engine did something for the first time that makes this true. */
const once = (when: () => boolean, then: () => void) => {
  let isDone = false;
  return () => {
    if (isDone || !when()) return;
    isDone = true;
    then();
  };
};
/** Breaks off as a crash does, as soon as this is true. */
async function dieWhen(when: () => boolean, given: Take) {
  const { faults } = await withFaults({ onStep: () => (when() ? 'die' : undefined) }, () => doTake(given).catch(() => {}));
  expect(faults.isDown).toBe(true);
}

test('a staged file where a folder of the work comes, or the other way round, is not lost', async () => {
  let made = work(() => write('d/new.txt', 'work\n'));
  write('d', 'only staged\n');
  git('add', 'd');
  rmSync(join(folder, 'd'));
  for (const one of [checkTake, doTake]) expect((await problemOf(one(take(made))))?.paths).toEqual(['d']);
  expect(git('show', ':d')).toBe('only staged');
  git('rm', '-q', '--cached', 'd');

  made = work(() => write('e', 'work\n'));
  write('e/mine.txt', 'only staged\n');
  git('add', 'e/mine.txt');
  rmSync(join(folder, 'e'), { recursive: true });
  for (const one of [checkTake, doTake]) expect((await problemOf(one(take(made))))?.paths).toEqual(['e/mine.txt']);
  expect(git('show', ':e/mine.txt')).toBe('only staged');
});

test('a file with a name that Puffin once used beside the project stays', async () => {
  const names = ['.puffin-accept-new-0', '.puffin-accept-old-0', 'new/.puffin-accept-new-1'];
  for (const name of names) write(name, 'mine\n');
  write('.git/puffin-accept-note', 'mine\n');
  const { result } = await withFaults({ onStep: once(() => existsSync(join(folder, 'becomes-folder/inside.txt')), () => write('new/ünïcode and\n.txt', 'mine\n')) }, () => problemOf(doTake(take())));
  expect(result?.message).toContain('Nothing was changed.');
  for (const name of [...names, 'new/ünïcode and\n.txt', '.git/puffin-accept-note']) expect(readFileSync(join(folder, name), 'utf8')).toBe('mine\n');
});

for (const isSameSize of [false, true]) {
  test(`what is saved over a new file stays when another file brings all of it back${isSameSize ? ', also with the size and the time of the new one' : ''}`, async () => {
    const made = work(() => (write('a.txt', 'work\n'), write('b.txt', 'work\n')));
    const mine = isSameSize ? 'mine\n' : 'mine, and longer\n';
    const onStep = once(() => existsSync(join(folder, 'a.txt')), () => {
      const { atime, mtime } = statSync(join(folder, 'a.txt'));
      for (const name of ['a.txt', 'b.txt']) writeFileSync(join(folder, name), mine);
      utimesSync(join(folder, 'a.txt'), atime, mtime);
    });
    const { result } = await withFaults({ onStep }, () => problemOf(doTake(take(made))));
    expect(result?.message).toContain('Nothing was changed.');
    expect(['a.txt', 'b.txt'].map((name) => readFileSync(join(folder, name), 'utf8'))).toEqual([mine, mine]);
    expect(git('rev-parse', 'main')).toBe(commits.from);
  });
}

/** Does this at each step of an Accept, each time in a project of its own. `beside` is an empty folder outside it. */
async function atEveryStep(made: { from: string; to: string }, act: (place: string, beside: string) => void, look: (place: string, beside: string, saved: Saved[], at: number) => void) {
  let count = 0;
  const whole = join(room, 'whole');
  copy(folder, whole);
  await withFaults({ onStep: () => void count++ }, () => doTake(take({ ...made, repository: whole })));
  rmSync(whole, { recursive: true });
  expect(count).toBeGreaterThan(20);
  await forEach(count, async (at) => {
    const [place, beside] = [join(room, `at-${at}`), join(room, `beside-${at}`)];
    copy(folder, place);
    mkdirSync(beside);
    const saved: Saved[] = [];
    let step = 0;
    const { result } = await withFaults({ onStep: () => void (++step === at && act(place, beside)) }, () => problemOf(doTake(take({ ...made, repository: place }), saved)));
    expect(result, `step ${at}`).not.toBeInstanceOf(TornError);
    saved.push(...(await lateSaves(place, 'main')));
    look(place, beside, saved, at);
    for (const one of [place, beside]) rmSync(one, { recursive: true });
  });
}

test('a save of the same size and time in a file that is being replaced is noticed, at any step', { timeout: 600_000 }, async () => {
  const made = work(() => write('changed.txt', 'the work\n'));
  await atEveryStep(made, (place) => {
    const file = join(place, 'changed.txt');
    if (!existsSync(file)) return writeFileSync(file, 'MINE\n');
    const { atime, mtime, size } = statSync(file);
    writeFileSync(file, 'MINE\n'.padStart(size));
    utimesSync(file, atime, mtime);
  }, (place, _, saved, at) => {
    const versions = [join(place, 'changed.txt'), ...saved.map((one) => one.place)].map((path) => readFileSync(path, 'utf8'));
    expect(versions.some((text) => text.includes('MINE')), `step ${at}`).toBe(true);
  });
});

test('a folder that becomes a link meanwhile, at any step, leads nothing out of the project', { timeout: 600_000 }, async () => {
  const made = work(() => (write('deep/in/deleted.txt', 'work\n'), write('deep/in/new.txt', 'work\n')));
  await atEveryStep(made, (place, beside) => {
    writeFileSync(join(beside, 'deleted.txt'), 'deep/in/deleted.txt\n'); // The same as in the project.
    renameSync(join(place, 'deep/in'), join(place, 'moved'));
    symlinkSync(beside, join(place, 'deep/in'));
  }, (_, beside, __, at) => {
    expect(filesOf(beside), `step ${at}`).toEqual({ 'deleted.txt': '644 deep/in/deleted.txt\n' });
  });
});

test('when another repository is at the place of an old worktree, nothing happens in it', async () => {
  git('stash', '-qu');
  git('switch', '-q', '--detach');
  const second = join(room, 'second');
  git('worktree', 'add', '-q', second, 'main');
  const link = readFileSync(join(second, '.git'), 'utf8');
  rmSync(second, { recursive: true });
  copy(template, second); // Another repository, with the same files and the same branch.
  const before = all(second);
  await doTake(take());
  expect(all(second)).toEqual(before);
  expect(git('rev-parse', 'main')).toBe(commits.to);
  // Also when a part of it leads back to ours.
  rmSync(join(second, '.git'), { recursive: true });
  mkdirSync(join(second, 'inside'));
  writeFileSync(join(second, 'inside/.git'), link);
  const files = filesOf(second);
  await doTake(undoing(take()));
  expect(filesOf(second)).toEqual(files);
  rmSync(second, { recursive: true });
});

test('a repository that is away is not taken for one where nothing happened, and it is finished when it is back', async () => {
  const given = { ...take(), at: await checkTake(take()) };
  await dieWhen(() => existsSync(join(folder, 'becomes-folder/inside.txt')), given);
  const away = join(room, 'away');
  renameSync(folder, away);
  for (const one of [stateOfTake, doTake]) expect(await problemOf(one(given))).toBeInstanceOf(AwayError);
  // Another one in its place is not it.
  copy(template, folder);
  const before = all();
  for (const one of [stateOfTake, doTake]) expect(await problemOf(one(given))).toBeInstanceOf(AwayError);
  expect(all()).toEqual(before);
  rmSync(folder, { recursive: true });
  renameSync(away, folder);
  expect(await stateOfTake(given)).toBe('begun');
  await doTake(given);
  expect(all().left).toEqual([]);
  expect(readFileSync(join(folder, 'changed.txt'), 'utf8')).toBe('the work\n');
});

// Making a branch needs no lock of git, so it can happen at any moment.
for (const [when, isMoved] of [['before', false], ['after', true]] as const) {
  test(`after a crash and another branch made there ${when} the commit came, the files belong with that branch`, async () => {
    const given = { ...take(), at: await checkTake(take()) };
    const isIn = () => existsSync(join(folder, 'becomes-folder/inside.txt'));
    if (isMoved) await dieWhen(isIn, given);
    else await dieWhen(() => existsSync(join(folder, '.git/puffin-accept/list')), given);
    rmSync(join(folder, '.git/index.lock'), { force: true });
    git('switch', '-qc', 'mine-now');
    const went = await problemOf(doTake(given));
    if (went) {
      expect(went).toBeInstanceOf(TornError);
      await doTake(undoing(given));
    }
    expect(git('rev-parse', 'mine-now')).toBe(isMoved ? commits.to : commits.from);
    expect(git('rev-parse', 'main')).toBe(isMoved ? commits.to : commits.from);
    // Only what the user had is different.
    expect(git('diff', '--cached', '--name-only').split('\n')).toEqual(['mine-both.txt', 'mine-staged.txt']);
    expect(git('diff', '--name-only').split('\n')).toEqual(['mine-both.txt', 'mine-deleted.txt', 'mine-unstaged.txt']);
    expect(all().left).toEqual([]);
  });
}

test('another branch that is made during Accept does not get the files of a commit that it does not have', { timeout: 600_000 }, async () => {
  const whole = join(room, 'whole');
  copy(template, whole);
  let count = 0;
  await withFaults({ onStep: () => void count++ }, () => doTake(take({ repository: whole })));
  const ends = new Set<string>();
  await forEach(Math.ceil(count / 4), async (number) => {
    const at = number * 4 - 3;
    const place = join(room, `switch-${at}`);
    copy(template, place);
    let step = 0;
    const { result } = await withFaults({ onStep: () => void (++step === at && gitIn(place)('switch', '-qc', 'elsewhere')) }, () => problemOf(doTake(take({ repository: place }))));
    expect(result, `step ${at}`).not.toBeInstanceOf(TornError);
    expect(gitIn(place)('diff', '--cached', '--name-only').split('\n'), `step ${at}`).toEqual(['mine-both.txt', 'mine-staged.txt']);
    expect(gitIn(place)('rev-parse', 'main'), `step ${at}`).toBe(result ? commits.from : commits.to);
    ends.add(gitIn(place)('rev-parse', 'elsewhere') === commits.to ? 'with' : 'without');
    rmSync(place, { recursive: true });
  });
  expect(ends).toEqual(new Set(['with', 'without']));
});

test('an engine does not take the lock of another one that lives, and does take that of a dead one', async () => {
  const lock = join(folder, '.git/index.lock');
  const other = spawn('/bin/sleep', ['60'], { stdio: 'ignore' });
  const started = spawnSync('/bin/ps', ['-o', 'lstart=', '-p', String(other.pid)], { encoding: 'utf8' }).stdout.trim();
  const { identify } = await import('../src/engine/leftovers.ts');
  const mark = JSON.stringify(identify(other.pid!));
  expect([started !== '', mark.includes(String(other.pid))]).toEqual([true, true]);
  writeFileSync(lock, mark);
  const before = all();
  expect((await problemOf(doTake(take())))?.message).toContain('Another git command is busy');
  expect(readFileSync(lock, 'utf8')).toBe(mark);
  expect(all()).toEqual(before);
  const gone = new Promise((done) => other.once('exit', done));
  other.kill();
  await gone;
  // Many at once: one of them does it, and the others see that.
  const all8 = await Promise.all(Array.from({ length: 8 }, () => problemOf(doTake(take()))));
  expect(all8.filter((one) => one === null).length).toBeGreaterThan(0);
  expect(git('rev-parse', 'main')).toBe(commits.to);
  expect([existsSync(lock), readdirSync(join(folder, '.git')).filter((name) => name.startsWith('puffin-lock'))]).toEqual([false, []]);
});

test('taking over the lock of a dead engine never touches that of one that came first', async () => {
  const own = join(folder, '.git');
  const lock = join(own, 'index.lock');
  const other = spawn('/bin/sleep', ['60'], { stdio: 'ignore' });
  const { identify } = await import('../src/engine/leftovers.ts');
  const mark = JSON.stringify(identify(other.pid!));
  writeFileSync(lock, JSON.stringify({ pid: 99_998, started: 'long ago' }));
  let isFirst = false;
  const seen: boolean[] = [];
  const onStep = (name: string) => {
    if (isFirst) seen.push(existsSync(lock) && readFileSync(lock, 'utf8') === mark);
    // This one saw the dead one, and now the other is a moment earlier.
    if (name === 'after writeFile' && !isFirst) writeFileSync(lock, mark);
    isFirst ||= name === 'after writeFile';
  };
  const { result } = await withFaults({ onStep }, () => problemOf(lockIndex(own)));
  other.kill();
  expect(result?.message).toContain('Another git command is busy');
  expect([isFirst, seen.every(Boolean), readFileSync(lock, 'utf8')]).toEqual([true, true, mark]);
});

test('the lock names the start as engines before UTC read it, and an engine that lives keeps it in both forms', async () => {
  const own = join(folder, '.git');
  const lock = join(own, 'index.lock');
  const inZone = (pid: number) => execFileSync('/bin/ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', env: { LC_ALL: 'C' } }).trim();
  const { identify } = await import('../src/engine/leftovers.ts');
  const ours = await lockIndex(own);
  const { started, startedUtc } = JSON.parse(readFileSync(lock, 'utf8')) as Record<string, string>;
  expect([started, startedUtc]).toEqual([inZone(process.pid), identify(process.pid)!.started]);
  await ours.open();
  const other = spawn('/bin/sleep', ['60'], { stdio: 'ignore' });
  try {
    const { started: utc, ...rest } = identify(other.pid!)!;
    const old = { ...rest, started: inZone(other.pid!) };
    // Also when the other one wrote its lock in another time zone.
    for (const holder of [old, { ...old, startedUtc: utc }, { ...rest, started: 'Fri Dec 25 01:02:03 2026', startedUtc: utc }]) {
      writeFileSync(lock, JSON.stringify({ ...holder, id: 'other' }));
      expect((await problemOf(lockIndex(own)))?.message).toContain('Another git command is busy');
    }
    writeFileSync(lock, JSON.stringify({ ...old, startedUtc: '2026-12-01T00:00:00.000Z', id: 'other' })); // Its number belongs to another one by now.
    await (await lockIndex(own)).open();
  } finally {
    other.kill();
  }
});

test('of many that find the lock of a dead engine, only one at a time is inside', async () => {
  const own = join(folder, '.git');
  const lock = join(own, 'index.lock');
  let [inside, most, count] = [0, 0, 0];
  for (let round = 0; round < 40; round++) {
    writeFileSync(lock, JSON.stringify({ pid: 99_998, started: 'long ago' }));
    await Promise.all(Array.from({ length: 6 }, async () => {
      const mine = await lockIndex(own).catch(() => null);
      if (!mine) return;
      count++;
      most = Math.max(most, ++inside);
      for (let wait = 0; wait < 5; wait++) await new Promise((done) => setImmediate(done));
      expect(existsSync(lock)).toBe(true);
      inside--;
      await (typeof mine === 'function' ? (mine as () => Promise<void>)() : mine.open());
    }));
    expect(existsSync(lock)).toBe(false);
  }
  expect([most, count >= 40]).toEqual([1, true]);
});

test('when someone deletes the lock of git, as its message says, what they stage then is not lost', { timeout: 600_000 }, async () => {
  const whole = join(room, 'whole-unlocked');
  copy(template, whole);
  let count = 0;
  // Between the last look at the lock and the new index lies one call to the system. Only a test gets in between.
  let last = 0;
  const { ino } = statSync(join(whole, '.git/index'));
  const onEach = () => {
    count++;
    if (!last && statSync(join(whole, '.git/index')).ino !== ino) last = count - 1;
  };
  await withFaults({ onStep: onEach }, () => doTake(take({ repository: whole })));
  const ends = new Set<string>();
  await forEach(Math.ceil(count / 3), async (number) => {
    const at = number * 3 - 2;
    const place = join(room, `unlocked-${at}`);
    copy(template, place);
    let [step, isDeleted] = [0, false];
    const onStep = () => {
      if (++step < at || step === last || isDeleted || !existsSync(join(place, '.git/index.lock'))) return;
      isDeleted = true;
      rmSync(join(place, '.git/index.lock'));
      write('staged-now.txt', 'just staged\n', place);
      gitIn(place)('add', 'staged-now.txt');
    };
    const { result } = await withFaults({ onStep }, () => problemOf(doTake(take({ repository: place }))));
    expect(gitIn(place)('rev-parse', 'main'), `step ${at}`).toBe(result ? commits.from : commits.to);
    if (isDeleted) expect(gitIn(place)('show', ':staged-now.txt'), `step ${at}`).toBe('just staged');
    const mine = ['mine-both.txt', 'mine-staged.txt', ...(isDeleted ? ['staged-now.txt'] : [])];
    expect(gitIn(place)('diff', '--cached', '--name-only').split('\n'), `step ${at}`).toEqual(mine);
    expect(existsSync(join(place, '.git/index.lock'))).toBe(false);
    ends.add(`${isDeleted} ${result ? 'refused' : 'done'}`);
    rmSync(place, { recursive: true });
  });
  expect(ends).toContain('true refused');
});

test('a version that is saved between the old and the new file is in its place, or its place is told', async () => {
  const made = work(() => write('changed.txt', 'the work\n'));
  const saved: Saved[] = [];
  const old = join(folder, '.git/puffin-accept/old/changed.txt');
  await withFaults({ onStep: once(() => existsSync(old), () => (writeFileSync(old, 'by a program that had it open\n'), write('changed.txt', 'by an editor\n'))) }, () => problemOf(doTake(take(made), saved)));
  saved.push(...(await lateSaves(folder, 'main')));
  expect(readFileSync(join(folder, 'changed.txt'), 'utf8')).toBe('by an editor\n');
  expect(saved.map(({ path, place }) => [path, readFileSync(place, 'utf8')])).toContainEqual(['changed.txt', 'by a program that had it open\n']);
});

test('what Accept replaced and undid is kept, with a list of where it was', async () => {
  chmodSync(join(folder, 'becomes-folder'), 0o600); // Git does not know this from 644.
  await doTake(take());
  expect(kept()).toContain('becomes-link.txt\n');
  const [name] = readdirSync(join(folder, '.git/puffin-kept'));
  const place = join(folder, '.git/puffin-kept', name!);
  expect(JSON.parse(readFileSync(join(place, 'about.json'), 'utf8'))).toMatchObject({ from: folder, isKnown: true });
  expect(filesOf(join(place, 'was/old'))).toMatchObject({ 'changed.txt': '644 changed.txt\n', 'becomes-folder': '600 becomes-folder\n', 'deep/in/deleted.txt': '644 deep/in/deleted.txt\n' });
});

/** Fails to put anything in the kept folder from this moment on, as with a full disk. */
const noArchive = async <T>(work: () => Promise<T>) => {
  const place = join(folder, '.git/puffin-kept');
  if (existsSync(place)) renameSync(place, `${place}-before`);
  writeFileSync(place, '');
  try {
    return await work();
  } finally {
    rmSync(place);
    if (existsSync(`${place}-before`)) renameSync(`${place}-before`, place);
  }
};
/** Another one, that has nothing to do with it. */
const unrelated = () => {
  const from = git('rev-parse', 'refs/heads/main');
  const tree = git('rev-parse', `${from}^{tree}`);
  const list = git('ls-tree', tree).split('\n').filter((line) => !line.endsWith('\tother.txt'));
  const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: folder, input: 'other\n', encoding: 'utf8' }).trim();
  const made = execFileSync('git', ['mktree'], { cwd: folder, input: [...list, `100644 blob ${blob}\tother.txt`].join('\n'), encoding: 'utf8' }).trim();
  return { from, to: git('commit-tree', made, '-p', from, '-m', 'other') };
};

test('when the old files cannot be put away after an Accept, the next one does not undo it', async () => {
  await noArchive(() => doTake(take()));
  const done = all();
  expect(git('rev-parse', 'HEAD')).toBe(commits.to);
  expect(await stateOfTake(take())).toBe('done');
  const next = unrelated();
  await doTake(take(next));
  expect(git('rev-parse', 'HEAD~1')).toBe(commits.to);
  expect(all().files).toEqual({ ...done.files, 'other.txt': '644 other\n' });
  expect(all().left).toEqual([]);
  expect(kept()).toContain('becomes-link.txt\n');
});

test('what is saved in an old file that could not be put away is still named later', async () => {
  await noArchive(() => doTake(take()));
  await noArchive(() => expect(lateSaves(folder, 'main')).rejects.toThrow());
  writeFileSync(join(folder, '.git/puffin-accept/old/changed.txt'), 'late\n');
  const [found] = await lateSaves(folder, 'main');
  expect([found?.path, readFileSync(found!.place, 'utf8')]).toEqual(['changed.txt', 'late\n']);
  expect(all().left).toEqual([]);
});

test('an Accept that was undone and could not be put away is over too', async () => {
  // Someone saves in the last file just after the others got their new version.
  const failed = await noArchive(() => withFaults({ onStep: once(() => readFileSync(join(folder, 'changed.txt'), { encoding: 'utf8', flag: 'a+' }) === 'the work\n', () => write('changed.txt', 'mine\n')) }, () => doTake(take()).then(() => null, (error: unknown) => error)));
  if (failed.result === null) return expect(git('rev-parse', 'HEAD')).toBe(commits.to); // It came after the last look: then it is their change.
  expect(await stateOfTake(take())).toBe('before');
  // Then the user brings the same work in by hand. That is theirs.
  git('checkout', '-q', commits.to, '--', 'becomes-file', 'changed.txt');
  const mine = all().files;
  await doTake(take(unrelated()));
  expect(all().files).toEqual({ ...mine, 'other.txt': '644 other\n' });
});

test('a file is away only for as long as it takes to give the new one its name', async () => {
  const seen: string[] = [];
  let isAway = false;
  await withFaults({ onStep: (name) => {
    const now = lstatSync(join(folder, 'changed.txt'), { throwIfNoEntry: false }) === undefined;
    if (now) seen.push(name);
    isAway ||= now;
  } }, () => doTake(take()));
  expect([isAway, seen]).toEqual([true, ['after rename', 'link']]);
});

test('the file with which one engine takes over a lock goes, unless an engine holds it, and nothing else does', async () => {
  const place = realpathSync.native(mkdtempSync(join(tmpdir(), 'puffin-guards-')));
  const names = ['puffin-lock-0123456789abcdef', 'puffin-lock-fedcba9876543210', 'puffin-lock-00000000000000ff', 'puffin-lock-mine', 'other'];
  for (const name of names) writeFileSync(join(place, name), '');
  writeFileSync(join(place, 'puffin-lock-1111111111111111-journal'), 'of an engine that died between the two');
  writeFileSync(join(place, names[2]!), 'something');
  const holder = new DatabaseSync(join(place, names[1]!));
  holder.exec('begin exclusive');
  await tidyGuards(place);
  expect(readdirSync(place).sort()).toEqual([...names.slice(1), `${names[1]!}-journal`].sort());
  holder.close();
  await tidyGuards(place);
  expect(readdirSync(place).sort()).toEqual(names.slice(2).sort());
  rmSync(place, { recursive: true });
});

test('two that take over the same lock at once never both have it, also when the guard goes in between', async () => {
  const own = join(folder, '.git');
  const lock = join(own, 'index.lock');
  const guards = () => readdirSync(realpathSync.native(tmpdir())).filter((name) => /^puffin-lock-[0-9a-f]{16}$/.test(name));
  const guard = `puffin-lock-${createHash('sha256').update(lock).digest('hex').slice(0, 16)}`;
  for (let round = 0; round < 20; round++) {
    writeFileSync(lock, JSON.stringify({ pid: 99_998, started: 'long ago', id: String(round) }));
    const got = (await Promise.all([1, 2, 3].map(() => lockIndex(own).catch(() => null)))).filter((one) => one !== null);
    expect(got).toHaveLength(1);
    await got[0]!.open();
  }
  expect(guards()).not.toContain(guard);
});
