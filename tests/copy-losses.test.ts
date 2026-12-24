import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test } from 'vitest';
import { folder as data, naming, stop } from './engine-client.ts';
import { Store } from '../src/engine/store.ts';
import { Worktrees } from '../src/engine/worktrees.ts';
import { accept, begin, changesNothing, copiesRoot, copy, filesIn, git, gitIn, home, project, read, result, startReal, write, type Begun } from './worktree-client.ts';

// Ways in which a copy, or its removal, once reached the user's own files, or lost what was only in it.

/** What the engine does with the copies of this chat later on, such as after two weeks. */
async function later(work: (copies: Worktrees, store: Store) => Promise<void>) {
  stop();
  const store = new Store(data);
  await work(new Worktrees(store, copiesRoot), store).finally(() => store.close());
  await startReal();
}
const remove = (begun: Begun) => later((copies, store) => copies.remove(store.chat(begun.chatId)!));
const park = (begun: Begun) => later((copies, store) => copies.park(store.chat(begun.chatId)!));
const kept = () => {
  const place = join(copiesRoot, '.kept');
  return existsSync(place) ? readdirSync(place).map((name) => join(place, name, 'was')).filter(existsSync) : [];
};

test('removing a chat takes only its own copy, not what a link leads to', async () => {
  const above = await begin('echo x > x.txt');
  const { top } = copy(above);
  renameSync(dirname(top), join(home, 'moved'));
  symlinkSync(home, dirname(top)); // So the copy seems to be the project itself.
  await changesNothing(() => remove(above));
  expect(existsSync(join(home, 'moved/garden/x.txt'))).toBe(true);
});

test('a copy that was replaced by a link to the project, or by the project itself, is not one any more', async () => {
  const begun = await begin('echo x > x.txt');
  const { top } = copy(begun);
  for (const replace of [() => symlinkSync(project, top), () => execFileSync('/bin/cp', ['-R', project, top])]) {
    renameSync(top, `${top}-real`);
    replace();
    write('mine.txt', 'mine\n');
    await changesNothing(() => begun.client.request('throwAwayResult', naming(result(begun))));
    await changesNothing(() => begun.client.request('bringBackResult', naming(result(begun))));
    rmSync(top, { recursive: true });
    renameSync(`${top}-real`, top);
  }
  // And the chat goes on in a copy of its own, with the work in it.
  renameSync(top, `${top}-real`);
  symlinkSync(project, top);
  await begun.say('cat x.txt');
  expect([begun.client.texts(begun.chatId).at(-1), copy(begun).top === top]).toEqual(['x\n', false]);
  await changesNothing(() => remove(begun));
});

test('a copy that goes is kept for two weeks, and only what is old enough is deleted', async () => {
  const begun = await begin('echo x > x.txt; echo only here > .env');
  const { top } = copy(begun);
  await later(async (copies, store) => {
    await copies.remove(store.chat(begun.chatId)!);
    await copies.empty();
    const [was] = kept();
    expect(readFileSync(join(was!, '.env'), 'utf8')).toBe('only here\n');
    const about = join(dirname(was!), 'about.json');
    const known = JSON.parse(readFileSync(about, 'utf8')) as { from: string; keptAt: number };
    expect(known.from).toBe(top);
    writeFileSync(about, JSON.stringify({ ...known, keptAt: Date.now() - 15 * 24 * 60 * 60 * 1000 }));
    await copies.empty();
    expect(kept()).toEqual([]);
  });
});

test('a copy that lies still only goes when nothing in it would be missed', async () => {
  write('.env', 'KEY=1\n');
  const same = await begin('echo x > x.txt; mkdir node_modules; echo x > node_modules/x', { copies: ['.env'] });
  const { top } = copy(same);
  await park(same);
  expect(existsSync(top)).toBe(false);
});
for (const [what, command] of Object.entries({
  'a listed file that the agent changed': 'echo KEY=2 > .env',
  'a repository inside it': 'mkdir inner; cd inner; git init -q; echo x > a; git add .; git commit -qm x; echo more >> a',
  'a repository inside an ignored folder': 'echo out/ >> .gitignore; mkdir out; cd out; git init -q; echo x > a',
})) {
  test(`a copy that lies still stays because of ${what}`, async () => {
    write('.env', 'KEY=1\n');
    const begun = await begin(command, { copies: ['.env'] });
    const { top } = copy(begun);
    await park(begun);
    expect(existsSync(top)).toBe(true);
  });
}

test('hooks outside the project, borrowed objects and links that git has lead to nothing of the user', async () => {
  // Hooks that the user has for all their projects.
  const hooks = join(home, 'my-hooks');
  write('post-commit', '#!/bin/sh\necho ran > ran.txt\n', hooks);
  chmodSync(join(hooks, 'post-commit'), 0o755);
  git('config', 'core.hooksPath', hooks);
  // Objects that this repository borrows from another one.
  const lender = join(home, 'lender');
  execFileSync('git', ['clone', '-q', '--bare', project, lender]);
  rmSync(join(project, '.git/objects'), { recursive: true });
  mkdirSync(join(project, '.git/objects/info'), { recursive: true });
  writeFileSync(join(project, '.git/objects/info/alternates'), `${lender}/objects\n`);
  symlinkSync(join(project, '.git/config'), join(project, 'settings'));
  git('add', 'settings');
  git('commit', '-qm', 'link');
  const before = [readFileSync(join(hooks, 'post-commit'), 'utf8'), readFileSync(join(project, '.git/config'), 'utf8')];
  const begun = await begin('echo x > x.txt; git add x.txt; git commit -qm x; cat ran.txt; rm ran.txt; echo "# more" >> settings; echo "exit 1" >> "$(git config core.hooksPath)/post-commit"');
  expect(begun.client.texts(begun.chatId).at(-1)).toContain('ran\n');
  expect([readFileSync(join(hooks, 'post-commit'), 'utf8'), readFileSync(join(project, '.git/config'), 'utf8')]).toEqual(before);
  expect(readFileSync(join(copy(begun).top, '.git/config'), 'utf8')).toContain('# more');
  expect(filesIn(begun)).toEqual(['added x.txt']); // Not the link, which only leads elsewhere here.
  renameSync(lender, `${lender}-gone`);
  expect(gitIn(copy(begun).top, 'fsck', '--connectivity-only', '--no-dangling')).toBe('');
  renameSync(`${lender}-gone`, lender);
  expect(await accept(begun)).toMatchObject({ ok: true });
  expect(git('show', 'main:settings')).toBe(join(project, '.git/config'));
});

test('when the agent begins another repository in its copy, its work can still be accepted', async () => {
  const begun = await begin('echo x > x.txt; rm -rf .git; git init -q; git add .; git commit -qm other; echo y > y.txt');
  expect(filesIn(begun)).toEqual(['added x.txt', 'added y.txt']);
  await begun.say('rm -rf .git; git init -q; echo z > z.txt');
  expect(filesIn(begun)).toEqual(['added x.txt', 'added y.txt', 'added z.txt']);
  expect(await accept(begun)).toMatchObject({ ok: true });
  expect([read('x.txt'), read('y.txt'), read('z.txt'), git('log', '--format=%an').split('\n').length]).toEqual(['x\n', 'y\n', 'z\n', 2]);
  expect(kept().length).toBeGreaterThan(0); // What was in those repositories.
});
