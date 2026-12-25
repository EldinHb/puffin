import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test } from 'vitest';
import { folder as data, naming, stop } from './engine-client.ts';
import { Store } from '../src/engine/store.ts';
import { Worktrees } from '../src/engine/worktrees.ts';
import { accept, begin, changesNothing, copiesRoot, copy, filesIn, git, gitIn, home, keptHome, project, read, result, startReal, write, type Begun } from './worktree-client.ts';

// Ways in which a copy, or its removal, once reached the user's own files, or lost what was only in it.

/** What the engine does with the copies of this chat later on, such as after two weeks. */
async function later(work: (copies: Worktrees, store: Store) => Promise<void>) {
  stop();
  const store = new Store(data);
  await work(new Worktrees(store, copiesRoot, keptHome), store).finally(() => store.close());
  await startReal();
}
const remove = (begun: Begun) => later((copies, store) => copies.remove(store.chat(begun.chatId)!));
const park = (begun: Begun) => later((copies, store) => copies.park(store.chat(begun.chatId)!));
const kept = () => {
  return existsSync(keptHome) ? readdirSync(keptHome).map((name) => join(keptHome, name, 'was')).filter(existsSync) : [];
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

test('a copy that goes is kept for 14 days on which Puffin ran, and then deleted', async () => {
  const begun = await begin('echo x > x.txt; echo only here > .env');
  const { top } = copy(begun);
  await later(async (copies, store) => {
    await copies.remove(store.chat(begun.chatId)!);
    await copies.empty(() => {});
    const [was] = kept();
    expect(readFileSync(join(was!, '.env'), 'utf8')).toBe('only here\n');
    expect(await copies.kept()).toMatchObject([{ from: top, daysLeft: 14 }]);
    // The computer was off for three weeks, and that is one day.
    const passes = (days: number) => {
      const known = JSON.parse(store.setting('days')!) as { at: number };
      store.setSetting('days', JSON.stringify({ ...known, boot: 'before', at: Date.now() - days * 24 * 60 * 60 * 1000 }));
    };
    passes(21);
    await copies.empty(() => {});
    expect(await copies.kept()).toMatchObject([{ daysLeft: 14 }]);
    for (let day = 0; day < 14; day++) {
      expect(kept()).toHaveLength(1);
      passes(1);
      await copies.empty(() => {});
    }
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

test('an own link of git that leads to the project through somewhere else goes to the copy', async () => {
  const elsewhere = join(home, 'elsewhere');
  mkdirSync(elsewhere);
  symlinkSync(project, join(elsewhere, 'alias'));
  symlinkSync(join(elsewhere, 'alias/.git/config'), join(project, 'indirect'));
  symlinkSync(join(elsewhere, 'alias/new-file'), join(project, 'to-nothing'));
  git('add', '.');
  git('commit', '-qm', 'links');
  const begun = await begin('echo "# mine" >> indirect; echo x > to-nothing'); // It checks that nothing of the user changes.
  expect(read('.git/config', copy(begun).top)).toContain('# mine');
  expect(existsSync(join(project, 'new-file'))).toBe(false);
});

test('nothing that the engine writes in a copy goes through a link that the agent made', async () => {
  write('secret', 'only here\n');
  write('.gitignore', 'secret\n.env\n');
  git('add', '.gitignore');
  git('commit', '-qm', 'ignore');
  const begun = await begin('echo x > x.txt');
  for (const name of ['puffin-index', 'puffin-refs-new', 'puffin-refs', 'logs/HEAD', 'ORIG_HEAD', 'refs/heads/deep']) {
    // This also compares everything of the user before and after.
    await begun.say(`mkdir -p .git/$(dirname ${name}); rm -rf .git/${name}; ln -s '${project}/secret' .git/${name}; echo ${name} > y.txt`);
    expect(read('y.txt', copy(begun).top)).toBe(`${name}\n`);
    await changesNothing(() => begun.client.request('throwAwayResult', naming(result(begun))));
    await changesNothing(() => begun.client.request('bringBackResult', naming(result(begun))));
  }
});

test('what someone writes by hand in a copy after Throw away is kept and named by Bring back', async () => {
  const begun = await begin('echo x > x.txt');
  const { top } = copy(begun);
  await begun.client.ask('throwAwayResult', naming(result(begun)));
  write('a.txt', 'by hand\n', top);
  write('sub/new.txt', 'by hand too\n', top);
  const { saved } = await begun.client.ask('bringBackResult', naming(result(begun)));
  expect(saved.map(({ path, place }) => [path, readFileSync(place, 'utf8')]).sort()).toEqual([['a.txt', 'by hand\n'], ['sub/new.txt', 'by hand too\n']]);
  expect([read('x.txt', top), existsSync(join(top, 'sub'))]).toEqual(['x\n', false]);
  // And it is in the list of what is kept.
  const { kept: listed } = await begun.client.ask('listKept', {});
  expect(listed).toMatchObject([{ kind: 'brought-back', files: ['a.txt', 'sub/new.txt'], fileCount: 2, chatTitle: expect.any(String) as unknown }]);
  // Without such changes there is nothing to name.
  await begun.client.ask('throwAwayResult', naming(result(begun)));
  expect(await begun.client.ask('bringBackResult', naming(result(begun)))).toEqual({ saved: [] });
  await begun.client.ask('deleteKept', { ids: listed.map(({ id }) => id) });
  expect((await begun.client.ask('listKept', {})).kept).toEqual([]);
  expect(await begun.client.request('deleteKept', { ids: [project] })).toMatchObject({ ok: false, problem: { code: 'not-found' } });
  expect(existsSync(project)).toBe(true);
});

test('a tag with words of its own stays in the list, however often a turn ends', async () => {
  const begun = await begin('git tag -a memo -m "only here"; echo x > x.txt');
  expect(copy(begun).kept.map(({ name }) => name)).toEqual(['tag memo']);
  await begun.say('echo y > y.txt');
  expect(copy(begun).kept.map(({ name }) => name)).toEqual(['tag memo']);
});

test('a kept copy leaves out what the setup made and nobody changed, and nothing else', async () => {
  const begun = await begin('echo mine > node_modules/lib/changed.js; echo mine > node_modules/lib/added.js; echo x > x.txt', { setup: 'mkdir -p node_modules/lib node_modules/other; for f in lib/changed lib/same other/same; do echo made > node_modules/$f.js; done' });
  await remove(begun);
  const [was] = kept();
  const below = (at: string): string[] => readdirSync(at, { withFileTypes: true }).flatMap((one) => (one.isDirectory() ? below(join(at, one.name)) : [join(at, one.name).slice(was!.length + 1)]));
  expect(below(join(was!, 'node_modules')).sort()).toEqual(['node_modules/lib/added.js', 'node_modules/lib/changed.js']);
  expect(read('x.txt', was)).toBe('x\n');
  expect(JSON.parse(readFileSync(join(dirname(was!), 'about.json'), 'utf8'))).toMatchObject({ kind: 'removed-chat', leftOut: ['node_modules/'] });
});

test('what someone writes by hand in a copy before a rewind is kept too, and not what the agent wrote', async () => {
  const begun = await begin('echo x > x.txt');
  await begun.say('echo agent > a.txt');
  write('b.txt', 'by hand\n', copy(begun).top);
  await begun.client.ask('rewind', { chatId: begun.chatId, turnId: begun.client.chat(begun.chatId).turns.at(-1)!.id });
  expect(read('b.txt', copy(begun).top)).toBe('b\n');
  const { kept: listed } = await begun.client.ask('listKept', {});
  expect(listed).toMatchObject([{ kind: 'brought-back', files: ['b.txt'] }]);
  expect(read('b.txt', listed[0]!.place)).toBe('by hand\n');
});

test('something that could not be deleted as a whole is tried again', async () => {
  const begun = await begin('echo x > x.txt');
  await remove(begun);
  const [was] = kept();
  renameSync(dirname(was!), join(keptHome, 'going-12345678'));
  await later((copies) => copies.empty(() => {}));
  expect(kept()).toEqual([]);
});

test('names that only got other capitals are in the result, and a rewind gives them back', async () => {
  write('src/Foo/one.txt', '1\n');
  write('src/Foo/two.txt', '2\n');
  write('README.md', 'r\n');
  git('add', '.');
  git('commit', '-qm', 'more');
  const begun = await begin('true');
  await begun.say('mv src/Foo src/foo; mv README.md Readme.md; echo more >> src/foo/one.txt');
  expect(filesIn(begun)).toEqual(['deleted README.md', 'added Readme.md', 'deleted src/Foo/one.txt', 'deleted src/Foo/two.txt', 'added src/foo/one.txt', 'added src/foo/two.txt']);
  const names = () => [...readdirSync(join(copy(begun).top, 'src')), ...readdirSync(copy(begun).top).filter((name) => /readme/i.test(name))];
  await begun.client.ask('rewind', { chatId: begun.chatId, turnId: begun.client.chat(begun.chatId).turns.at(-1)!.id });
  expect(names()).toEqual(['Foo', 'README.md']);
  await begun.client.ask('undoRewind', { chatId: begun.chatId });
  expect(names()).toEqual(['foo', 'Readme.md']);
  expect(await accept(begun)).toMatchObject({ ok: true });
  expect([git('ls-files', 'src').split('\n'), readdirSync(join(project, 'src')), git('status', '--porcelain')]).toEqual([['src/foo/one.txt', 'src/foo/two.txt'], ['foo'], '']);
});

test('a folder gets its old capitals back with a rewind, also when something ignored is in it', async () => {
  write('.gitignore', '*.log\n');
  write('Src/Foo/one.txt', '1\n');
  git('add', '.');
  git('commit', '-qm', 'more');
  const begun = await begin('echo l > Src/Foo/x.log; echo l > Src/y.log');
  await begun.say('mv Src/Foo Src/foo; mv Src src');
  await begun.client.ask('rewind', { chatId: begun.chatId, turnId: begun.client.chat(begun.chatId).turns.at(-1)!.id });
  const { top } = copy(begun);
  expect([readdirSync(top).filter((name) => /src/i.test(name)), readdirSync(join(top, 'Src'))]).toEqual([['Src'], ['Foo', 'y.log']]);
  expect(readFileSync(join(top, 'Src/Foo/x.log'), 'utf8')).toBe('l\n');
  await begun.say('echo n > n.txt');
  expect(filesIn(begun)).toEqual(['added n.txt']);
});

for (const precompose of ['true', 'false']) {
  test(`a name with an accent that gets other capitals is in the result once (precomposeUnicode ${precompose})`, async () => {
    git('config', 'core.precomposeUnicode', precompose);
    const [from, to] = [['E\u0301t.txt', 'Cafe\u0301.txt'], ['e\u0301t.txt', 'cafe\u0301.txt']] as const;
    for (const name of from) write(name, `${name}\n`);
    git('add', '.');
    git('commit', '-qm', 'accents');
    const begun = await begin(from.map((name, index) => `mv ${name} ${to[index]!}`).join('; '));
    await begun.say('echo n > n.txt');
    const inGit = (name: string) => (precompose === 'true' ? name.normalize() : name);
    expect((filesIn(begun) ?? []).sort()).toEqual([...from.map((name) => `deleted ${inGit(name)}`), ...to.map((name) => `added ${inGit(name)}`), 'added n.txt'].sort());
  });
}

test('two names in git for one folder on the disk are no rename', async () => {
  write('src/Foo/one.txt', '1\n');
  git('add', '.');
  git('update-index', '--add', '--cacheinfo', `100644,${git('rev-parse', 'HEAD:b.txt')},src/foo/two.txt`);
  git('commit', '-qm', 'both');
  git('checkout', '-q', '--', '.');
  const begun = await begin('echo x > x.txt');
  expect(filesIn(begun)).toEqual(['added x.txt']);
});
