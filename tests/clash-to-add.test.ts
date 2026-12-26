import { expect, test, vi } from 'vitest';
import type * as Git from '../src/engine/git.ts';
import { naming } from './engine-client.ts';
import { accept, begin, result } from './worktree-client.ts';

// Every file counts as too large to read here, see `clash-large.test.ts`.
vi.mock('../src/engine/git.ts', async (original) => {
  const real = await original<typeof Git>();
  const git: typeof real.git = (folder, args, options) => {
    if (args[0] === 'cat-file' && args[1] === 'blob' && /^[0-9a-f]+$/.test(args[2]!)) return Promise.reject(new Error('stdout maxBuffer length exceeded'));
    return args[0] === 'cat-file' && args[1] === '-s' ? Promise.resolve('300000000') : real.git(folder, args, options);
  };
  return { ...real, git };
});

const AS = 'git -c user.name=x -c user.email=x@x';
const MERGES = `B=$(git symbolic-ref --short HEAD); git switch -qc side; echo side > a.txt; ${AS} commit -qam side; git switch -q "$B"; echo main > a.txt; ${AS} commit -qam main; ${AS} merge side; true`;
const NOTE = 'Git still lists a.txt as not solved. Once it is right, add it in the copy with `git add`, or say that you solved it.';

test('a very large file without markers that is not added: the card says what is left to do, and both ways work', async () => {
  const begun = await begin(MERGES);
  expect(result(begun).repositories[0]).toMatchObject({ clashes: ['a.txt'] });
  expect(result(begun).repositories[0]!.notes ?? []).not.toContain(NOTE);
  await begun.say('echo both > a.txt');
  expect(result(begun).repositories[0]).toMatchObject({ clashes: ['a.txt'], notes: [NOTE] });
  expect(await accept(begun)).toMatchObject({ ok: false });
  await begun.say('git add a.txt');
  expect(result(begun)).toMatchObject({ problem: null });
  expect(result(begun).repositories[0]!.notes ?? []).not.toContain(NOTE);
  expect(await accept(begun)).toMatchObject({ ok: true });
});

test('the user can say that it is solved', async () => {
  const begun = await begin(MERGES);
  await begun.say('echo both > a.txt');
  await begun.client.ask('lookAgain', naming(result(begun)));
  expect(result(begun)).toMatchObject({ problem: null });
  expect(result(begun).repositories[0]!.notes ?? []).not.toContain(NOTE);
  expect(await accept(begun)).toMatchObject({ ok: true });
});
