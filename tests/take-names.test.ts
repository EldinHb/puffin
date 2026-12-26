import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { forEach, withFaults } from './steps.ts';
import { doTake, undoing } from '../src/engine/take.ts';
import { cases, contentsOf, isLoose, namesIn, projectWith, room } from './names.ts';
import { all, copy, gitIn, halfway, problemOf, write } from './take-project.ts';

// On most Macs a file is there under every name that only differs in capitals, or in how its accents are written.

describe.runIf(isLoose)('a name that only differs in capitals or accents', () => {
  for (const [index, [what, [before, after]]] of Object.entries(cases).entries()) {
    test(`${what}: Accept has all files, under their new names, and undoing it too`, async () => {
      const take = projectWith(`case-${index}`, before, after);
      const { repository } = take;
      const git = gitIn(repository);
      await doTake(take);
      expect([namesIn(repository), contentsOf(repository, after), git('status', '--porcelain')]).toEqual([Object.keys(after).sort(), after, '']);
      git('add', '-A');
      expect(git('diff', '--cached', '--name-status')).toBe('');
      await doTake(undoing(take));
      expect([namesIn(repository), contentsOf(repository, before), git('status', '--porcelain')]).toEqual([Object.keys(before).sort(), before, '']);
    });
  }

  test('an old folder that cannot be removed at the first try still gets its new name', async () => {
    for (const [index, what] of ['a folder', 'a folder, by its accents'].entries()) {
      const [before, after] = cases[what]!;
      const take = projectWith(`stuck-${index}`, before, after);
      const seen = new Set<string>();
      await withFaults({ onStep: (name) => {
        if (name !== 'rmdir' || seen.has('failed') || namesIn(take.repository).length) return;
        seen.add('failed');
        throw Object.assign(new Error('busy'), { code: 'EBUSY' });
      } }, () => doTake(take));
      expect([...seen]).toEqual(['failed']);
      expect([namesIn(take.repository), gitIn(take.repository)('status', '--porcelain')]).toEqual([Object.keys(after).sort(), '']);
    }
  });

  test('a part of a folder: every file is there', async () => {
    const [before, after] = [{ 'src/Foo/a.txt': 'a\n', 'src/Foo/b.txt': 'b\n' }, { 'src/foo/a.txt': 'a\n', 'src/Foo/b.txt': 'b\n' }];
    const take = projectWith('part', before, after);
    await doTake(take);
    expect([contentsOf(take.repository, after), gitIn(take.repository)('diff', '--name-status')]).toEqual([after, '']);
  });

  test('a change of the user in such a file is refused by its own name, and stays', async () => {
    const [before, after] = cases['a folder']!;
    const take = projectWith('mine', before, after);
    write('src/Foo/a.txt', 'mine\n', take.repository);
    const problem = await problemOf(doTake(take));
    expect(problem?.message).toBe('You are changing src/Foo/a.txt yourself. Nothing was changed.');
    expect(readFileSync(join(take.repository, 'src/Foo/a.txt'), 'utf8')).toBe('mine\n');
  });

  test('when it breaks off at any step, it can be finished and undone', { timeout: 1_800_000 }, async () => {
    const before = { 'Src/in/a.txt': 'a\n', 'Src/in/b.txt': 'b\n', Foo: 'A\n', bar: 'B\n' };
    const after = { 'src/in/a.txt': 'a\n', 'src/in/b.txt': 'new\n', foo: 'B\n', bar: 'A\n' };
    const start = projectWith('steps', before, after);
    const at = (name: string) => {
      copy(start.repository, join(room, name));
      return { ...start, repository: join(room, name) };
    };
    const whole = at('steps-whole');
    const { count } = (await withFaults({}, () => doTake(whole))).faults;
    const [first, last] = [all(start.repository), all(whole.repository)];
    // An old file that comes back can lie in a folder with its new name already. For git that is the same.
    const seen = ({ files, ...others }: ReturnType<typeof all>) => ({ ...others, files: Object.fromEntries(Object.entries(files).map(([path, text]) => [path.toLowerCase(), text]).sort()) as Record<string, string> });
    const states = new Set<string>();
    await forEach(count, async (step) => {
      for (const isCrash of [true, false]) {
        const [on, back] = [at(`on-${step}-${isCrash}`), at(`back-${step}-${isCrash}`)];
        await withFaults({ at: step, isCrash }, () => doTake(on).catch(() => {}));
        const state = halfway(on.repository, start.repository);
        if (!states.has(state)) {
          states.add(state);
          await withFaults({ at: step, isCrash }, () => doTake(back).catch(() => {}));
          await doTake(on);
          expect(seen(all(on.repository)), `step ${step}, on`).toEqual(seen(last));
          await doTake(undoing(back));
          expect(seen(all(back.repository)), `step ${step}, back`).toEqual(seen(first));
        }
        for (const one of [on, back]) rmSync(one.repository, { recursive: true });
      }
    });
    expect(states.size).toBeGreaterThan(15);
  });
});

describe('marks of the index', () => {
  const [before, after] = [{ 'a.txt': 'a\n', 'gone.txt': 'g\n', 'b.txt': 'b\n' }, { 'a.txt': 'the work\n', 'gone.txt': 'g\n', 'b.txt': 'the work\n' }];

  test('a file with skip-worktree or assume-unchanged that is there gets the work, and keeps its mark', async () => {
    const take = projectWith('marks', before, after);
    const git = gitIn(take.repository);
    git('update-index', '--skip-worktree', 'a.txt');
    git('update-index', '--assume-unchanged', 'b.txt');
    await doTake(take);
    expect([contentsOf(take.repository, after), git('ls-files', '-v')]).toEqual([after, 'S a.txt\nh b.txt\nH gone.txt']);
    await doTake(undoing(take));
    expect([contentsOf(take.repository, before), git('ls-files', '-v')]).toEqual([before, 'S a.txt\nh b.txt\nH gone.txt']);
  });

  test('when the user changed a file with such a mark, Accept is refused and says so', async () => {
    for (const flag of ['--skip-worktree', '--assume-unchanged']) {
      const take = projectWith(`marks-mine${flag}`, before, after);
      gitIn(take.repository)('update-index', flag, 'a.txt');
      write('a.txt', 'mine\n', take.repository);
      expect((await problemOf(doTake(take)))?.message, flag).toBe('You are changing a.txt yourself. Nothing was changed.');
      expect(contentsOf(take.repository, before)).toEqual({ ...before, 'a.txt': 'mine\n' });
    }
  });
});
