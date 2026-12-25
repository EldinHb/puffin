import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { naming } from './engine-client.ts';
import { accept, begin, copy, filesIn, git, gitIn, inputs, project, read, result, settled, write } from './worktree-client.ts';
import { beginIn, copies, grouped, heads } from './several-client.ts';

// The user changes commits that a chat already began on.

const REWRITTEN = 'main was rewritten since this work began, for example by an amend, a rebase or a reset. Nothing was changed.';
const clean = () => git('status', '--porcelain');

for (const [how, rewrite] of Object.entries({
  amend: () => { git('rm', '-q', 'secret.txt'); git('commit', '-q', '--amend', '--allow-empty', '--no-edit'); },
  reset: () => git('reset', '-q', '--hard', 'HEAD~1'),
  rebase: () => { git('reset', '-q', '--hard', 'HEAD~1'); write('c.txt', 'c\n'); git('add', '.'); git('commit', '-qm', 'c'); },
})) {
  test(`after a rewrite (${how}), Accept does not bring back what the user took out, and the update shows what is left`, async () => {
    write('secret.txt', 'key\n');
    git('add', '.');
    git('commit', '-qm', 'with a secret');
    const begun = await begin('echo w > w.txt');
    rewrite();
    const before = git('rev-parse', 'main');
    expect(filesIn(begun)).toEqual(['added w.txt']);
    expect(await accept(begun)).toMatchObject({ ok: false, problem: { code: 'outdated', message: REWRITTEN } });
    expect([git('rev-parse', 'main'), clean()]).toEqual([before, '']);
    // The next turn does not make the secret look like its own work either.
    await begun.say('echo v > v.txt');
    expect(filesIn(begun)).toEqual(['added v.txt', 'added w.txt']);
    expect(await accept(begun)).toMatchObject({ ok: false, problem: { message: REWRITTEN } });

    const turns = inputs.length;
    await begun.client.ask('solveConflict', naming(result(begun)));
    expect(inputs.length).toBe(turns); // Nothing clashes, so no agent is needed.
    expect(result(begun)).toMatchObject({ state: 'open', problem: null });
    expect([filesIn(begun), existsSync(join(copy(begun).folder, 'secret.txt'))]).toEqual([['added v.txt', 'added w.txt'], false]);
    expect(await accept(begun)).toMatchObject({ ok: true });
    expect([git('ls-files').includes('secret.txt'), existsSync(join(project, 'secret.txt')), read('w.txt'), clean()]).toEqual([false, false, 'w\n', '']);
    // And on from there.
    await begun.say('echo u > u.txt');
    expect(filesIn(begun)).toEqual(['added u.txt']);
    expect(await accept(begun)).toMatchObject({ ok: true });
  });
}

test('a new branch does not get back what the user took out either', async () => {
  write('secret.txt', 'key\n');
  git('add', '.');
  git('commit', '-qm', 'with a secret');
  const begun = await begin('echo w > w.txt');
  git('rm', '-q', 'secret.txt');
  git('commit', '-q', '--amend', '--allow-empty', '--no-edit');
  expect(await accept(begun, { newBranch: 'theirs' })).toMatchObject({ ok: false, problem: { code: 'outdated', message: expect.stringContaining('So a new branch from there would miss them. Nothing was changed.') as string } });
  expect(git('branch', '--list', 'theirs')).toBe('');
  await begun.client.ask('solveConflict', naming(result(begun)));
  expect(await accept(begun, { newBranch: 'theirs' })).toMatchObject({ ok: true });
  expect(git('ls-tree', '--name-only', 'theirs').split('\n')).toEqual(['.gitignore', 'a.txt', 'b.txt', 'w.txt']);
});

test('when the agent changed what the user took out, that clashes, and the agent solves it', async () => {
  write('secret.txt', 'key\n');
  git('add', '.');
  git('commit', '-qm', 'with a secret');
  const begun = await begin('echo more >> secret.txt; echo w > w.txt');
  git('rm', '-q', 'secret.txt');
  git('commit', '-q', '--amend', '--allow-empty', '--no-edit');
  await accept(begun);
  await begun.client.ask('solveConflict', naming(result(begun)));
  await settled(begun.client, begun.chatId, 2);
  expect(inputs.at(-1)!.prompt).toContain('secret.txt');
  await begun.say('rm secret.txt');
  expect(filesIn(begun)).toEqual(['added w.txt']);
  expect(await accept(begun)).toMatchObject({ ok: true });
  expect(existsSync(join(project, 'secret.txt'))).toBe(false);
});

test('Accept never changes a path that the card does not show', async () => {
  write('lib/one.txt', 'one\ntwo\nthree\nfour\n');
  git('add', '.');
  git('commit', '-qm', 'lib');
  const begun = await begin('echo five >> lib/one.txt');
  git('mv', 'lib', 'src');
  git('commit', '-qm', 'moved');
  const before = git('rev-parse', 'main');
  expect(await accept(begun)).toMatchObject({ ok: false, problem: { code: 'outdated', message: expect.stringContaining('does not show: src/one.txt') as unknown } });
  expect([git('rev-parse', 'main'), clean()]).toEqual([before, '']);
  await begun.client.ask('solveConflict', naming(result(begun)));
  expect(filesIn(begun)).toEqual(['changed src/one.txt']);
  expect(await accept(begun)).toMatchObject({ ok: true });
  expect(read('src/one.txt')).toBe('one\ntwo\nthree\nfour\nfive\n');
});

test('when one of several repositories was rewritten, none changes, and all are brought up to date', async () => {
  const begun = await beginIn([['shop', 'change']], 'echo x > x.txt; echo y > ../shop/y.txt');
  const [garden, shop] = begun.folders as [string, string];
  gitIn(shop, 'rm', '-q', 'b.txt');
  gitIn(shop, 'commit', '-q', '--amend', '--allow-empty', '-m', 'without b');
  const before = heads(begun.folders);
  expect(await accept(begun)).toMatchObject({ ok: false, problem: { code: 'outdated', message: `shop: ${REWRITTEN}` } });
  expect([heads(begun.folders), existsSync(join(garden, 'x.txt'))]).toEqual([before, false]);
  await begun.client.ask('solveConflict', naming(result(begun)));
  expect(grouped(begun)).toEqual({ garden: ['added x.txt'], shop: ['added y.txt'] });
  expect(existsSync(join(copies(begun)[1]!.folder, 'b.txt'))).toBe(false);
  expect(await accept(begun)).toMatchObject({ ok: true });
  expect([gitIn(shop, 'ls-files').split('\n').includes('b.txt'), readFileSync(join(shop, 'y.txt'), 'utf8')]).toEqual([false, 'y\n']);
});

test('another message for the last commit changes no file, so nothing has to be brought up to date', async () => {
  const begun = await begin('echo w > w.txt');
  git('commit', '-q', '--amend', '-m', 'better words');
  expect(await accept(begun)).toMatchObject({ ok: true });
  expect(result(begun).repositories[0]!.accepted).toMatchObject({ newer: 0 });
  expect(git('log', '--format=%s').split('\n').slice(1)).toEqual(['better words']);
  await begun.say('echo v > v.txt');
  expect(filesIn(begun)).toEqual(['added v.txt']);
  expect(await accept(begun)).toMatchObject({ ok: true });
  expect(clean()).toBe('');
});
