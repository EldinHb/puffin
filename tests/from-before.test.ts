import { execFileSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, onTestFinished, test } from 'vitest';
import { LIMITS } from '../src/engine/from-before.ts';
import { eventually, folder as data, naming } from './engine-client.ts';
import { beginIn, grouped } from './several-client.ts';
import { accept, begin, copiesRoot, copy, filesIn, git, project, read, restart, result, results, settled, write, type Begun } from './worktree-client.ts';

// What was in a copy before the agent began, such as what the setup built or a file that Puffin copied from the
// folder of the user, stays out of the result, whoever takes the line for it out of `.gitignore`.

const PRIVATE = 'the private words of the user\n';
const SETUP = 'mkdir -p out; echo built > out/app.js; echo log > setup.log';
const EMPTY = 'echo "# nothing" > .gitignore';
const settings = { setup: SETUP, copies: ['local.cfg'] };
const MADE = 'Left out, because the setup made them: out/, setup.log.';
const COPIED = 'Left out, because Puffin copied it from your folder: local.cfg.';
const IN_FOLDER = 'What the agent made in this folder stays in its copy: out/.';
const NOTES = [MADE, COPIED, IN_FOLDER];

beforeEach(() => {
  write('.gitignore', 'out/\nlocal.cfg\n*.log\n');
  write('sub/a.txt', 'a\n');
  git('add', '.');
  git('commit', '-qm', 'ignore');
  write('local.cfg', PRIVATE);
});

const looks = (begun: Begun) => [filesIn(begun)?.sort(), result(begun).repositories.flatMap((one) => one.notes ?? [])];
const inMain = () => git('ls-tree', '-r', '--name-only', 'main').split('\n').sort();
const PROJECT = ['.gitignore', 'a.txt', 'b.txt', 'sub/a.txt'];
/** The user takes the lines out, and commits that. */
function tidy() {
  write('.gitignore', '# the user tidied this\n');
  git('commit', '-qam', 'tidy');
}
const accepted = async (begun: Begun) => {
  expect(await accept(begun)).toMatchObject({ ok: true });
  expect(read('local.cfg')).toBe(PRIVATE);
  expect(existsSync(join(project, 'out'))).toBe(false);
};
async function upToDate(begun: Begun) {
  const count = begun.client.chat(begun.chatId).turns.length;
  await begun.client.ask('solveConflict', naming(result(begun)));
  await eventually(() => expect(begun.client.chat(begun.chatId).turns.at(-1)!.state).not.toBe('working'));
  return count;
}

test('the agent empties .gitignore', async () => {
  const begun = await begin(EMPTY, settings);
  expect(looks(begun)).toEqual([['changed .gitignore'], NOTES]);
  // Git says the same to the agent.
  expect(execFileSync('git', ['status', '--porcelain'], { cwd: copy(begun).folder, encoding: 'utf8' })).toBe(' M .gitignore\n');
  await accepted(begun);
  expect(inMain()).toEqual(PROJECT);
  await begun.say('echo 1 > n.txt');
  expect(looks(begun)).toEqual([['added n.txt'], NOTES]);
  expect(read('out/app.js', copy(begun).folder)).toBe('built\n');
  // The setup runs again, on a commit that does not ignore it.
  rmSync(copiesRoot, { recursive: true, force: true });
  await begun.say('echo 2 > m.txt');
  expect(looks(begun)).toEqual([['added m.txt', 'added n.txt'], NOTES]);
  await accepted(begun);
  expect(inMain()).toEqual([...PROJECT, 'm.txt', 'n.txt'].sort());
});

test.each([true, false])('the user commits another .gitignore, and brings the chat up to date first: %s', async (isFirst) => {
  let begun = await begin('echo 1 > n.txt', settings);
  expect(looks(begun)).toEqual([['added n.txt'], []]);
  tidy();
  if (isFirst) await upToDate(begun);
  else await accepted(begun);
  await begun.say('echo 2 > m.txt');
  expect(looks(begun)).toEqual([isFirst ? ['added m.txt', 'added n.txt'] : ['added m.txt'], NOTES]);
  begun = await restart(begun.chatId);
  await begun.say('echo 3 >> m.txt');
  expect(looks(begun)[1]).toEqual(NOTES);
  await accepted(begun);
  expect(inMain()).toEqual([...PROJECT, 'm.txt', 'n.txt'].sort());
  expect(read('local.cfg', copy(begun).folder)).toBe(PRIVATE);
});

test('what the agent makes in such a folder stays in the copy, and the card names the folder', async () => {
  const begun = await begin(`${EMPTY}; echo mine > out/mine.js; mv out other`, settings);
  expect(looks(begun)).toEqual([['changed .gitignore'], ['Left out, because the setup made them: other/, setup.log.', COPIED, IN_FOLDER.replace('out/', 'other/')]]);
  await begun.say('mv other out');
  expect(looks(begun)).toEqual([['changed .gitignore'], NOTES]);
  await accepted(begun);
  expect(read('out/mine.js', copy(begun).folder)).toBe('mine\n');
});

test('a file that the agent adds to git by force, or that .gitignore wants, is as it was too', async () => {
  const begun = await begin('git add -f out/app.js local.cfg && git commit -qm "all of it" && printf "!out/\\n!setup.log\\n" >> .gitignore', settings);
  expect(looks(begun)).toEqual([['changed .gitignore'], NOTES]);
  await accepted(begun);
  expect(inMain()).toEqual(PROJECT);
});

test.each([
  ['in its place', 'echo more >> local.cfg', 'local.cfg'],
  ['as a new file', 'cat local.cfg > new; echo more >> new; mv new local.cfg', 'local.cfg'],
  ['with another name', 'mv local.cfg shown.cfg', 'shown.cfg'],
])('a file of the user that the agent changed is on the card, with its name: %s', async (_, command, name) => {
  const begun = await begin(`${command}; ${EMPTY}`, settings);
  const notes = [MADE, IN_FOLDER, `With what Puffin copied from your folder, because the agent changed or moved it, so look whether others may see it: ${name}.`];
  expect(looks(begun)).toEqual([[`added ${name}`, 'changed .gitignore'], notes]);
  // Also in a copy that is made again, with the file of the user in it anew.
  rmSync(copiesRoot, { recursive: true, force: true });
  await begun.say('echo 1 > n.txt');
  expect(looks(begun)[0]).toEqual(['added n.txt', `added ${name}`, 'changed .gitignore'].sort());
  expect(looks(begun)[1]!.at(-1)).toContain(`: ${name}.`);
});

test('a file that is written anew with the same words is not changed', async () => {
  const begun = await begin(`cp local.cfg new; mv new local.cfg; touch setup.log; git add -f setup.log; ${EMPTY}`, settings);
  expect(looks(begun)).toEqual([['changed .gitignore'], NOTES]);
});

test('a new file that is the same as one that Puffin copied is named as that', async () => {
  write('.gitignore', `${read('.gitignore')}small.cfg\npublic.cfg\n`);
  git('commit', '-qam', 'more');
  write('small.cfg', 'on\n');
  write('public.cfg', read('a.txt'));
  const begun = await begin('cp local.cfg shown.txt; cat local.cfg > b.txt; cp small.cfg s.txt; cp public.cfg p.txt; cp setup.log l.txt; echo own > own.txt', { setup: SETUP, copies: ['local.cfg', 'small.cfg', 'public.cfg'] });
  const notes = ['The same as local.cfg, which Puffin copied from your folder, so look whether others may see it: b.txt, shown.txt.'];
  expect(looks(begun)).toEqual([['added l.txt', 'added own.txt', 'added p.txt', 'added s.txt', 'added shown.txt', 'changed b.txt'], notes]);
  // Also when only what Puffin kept is there.
  rmSync(copiesRoot, { recursive: true, force: true });
  await begun.say('echo 1 > n.txt');
  expect(looks(begun)[1]).toEqual(notes);
  await begun.say('echo own > b.txt; echo own > shown.txt');
  expect(looks(begun)[1]).toEqual([]);
});

describe('a folder that the user chose to copy', () => {
  const FOLDER = ['.gitignore', 'secrets/a.txt', 'secrets/deep/b.txt', 'secrets/deep/c.txt'];
  const inFolder = { setup: SETUP, copies: ['secrets'] };
  beforeEach(() => {
    write('.gitignore', `${read('.gitignore')}secrets/\n`);
    git('commit', '-qam', 'more');
    for (const path of FOLDER.slice(1)) write(path, `${PRIVATE}${path}\n`);
  });
  const left = (paths: string) => `Left out, because Puffin copied ${paths.includes(',') ? 'them' : 'it'} from your folder: ${paths}.`;
  const same = (path: string, like: string) => `The same as ${like}, which Puffin copied from your folder, so look whether others may see it: ${path}.`;
  const other = (paths: string) => `With what Puffin copied from your folder, because the agent changed or moved it, so look whether others may see it: ${paths}.`;

  test.each([
    { name: 'a move out of it', does: 'mv secrets/a.txt shown.txt', files: ['added shown.txt'], notes: [other('shown.txt')] },
    { name: 'a plain copy', does: 'cp secrets/deep/b.txt shown.txt', files: ['added shown.txt'], notes: [same('shown.txt', 'secrets/deep/b.txt')] },
    { name: 'the whole folder under another name', does: 'mv secrets shown', files: ['added shown/a.txt', 'added shown/deep/b.txt', 'added shown/deep/c.txt'], notes: [other('shown/a.txt, shown/deep/b.txt, shown/deep/c.txt')] },
    { name: 'a change inside, while git ignores it', does: 'echo more >> secrets/a.txt; echo 1 > n.txt', files: ['added n.txt'], notes: [] },
    { name: 'a change inside, and git ignores it no longer', does: `echo more >> secrets/a.txt; echo mine > secrets/mine.txt; ${EMPTY}`, files: ['added secrets/a.txt', 'added secrets/mine.txt', 'changed .gitignore'], notes: [MADE, left('secrets/deep/b.txt, secrets/deep/c.txt'), IN_FOLDER, other('secrets/a.txt')] },
  ])('$name', async ({ does, files, notes }) => {
    const begun = await begin(does, inFolder);
    expect(looks(begun)).toEqual([files, notes]);
    rmSync(copiesRoot, { recursive: true, force: true });
    await begun.say('echo 2 > m.txt');
    expect(looks(begun)[0]).toEqual([...files, 'added m.txt'].sort());
    expect(looks(begun)[1]).toHaveLength(notes.length);
  });

  test('with too many files only the folder is known, and the card says so', async () => {
    const most = LIMITS.files;
    onTestFinished(() => void (LIMITS.files = most));
    LIMITS.files = 2;
    const begun = await begin(EMPTY, inFolder);
    expect(looks(begun)).toEqual([['changed .gitignore'], [MADE, left('secrets/'), 'What the agent made in these folders stays in its copy: out/, secrets/.', 'Puffin did not look inside this folder, because there is too much in it, so it does not know whether the agent took something from there: secrets/.']]);
  });

  test('one file of a folder that git ignores as a whole', async () => {
    const begun = await begin(`cp secrets/a.txt shown.txt; ${EMPTY}`, { setup: 'echo built > secrets/built.js', copies: ['secrets/a.txt'] });
    expect(looks(begun)).toEqual([['added shown.txt', 'changed .gitignore'], ['Left out, because the setup made it: secrets/built.js.', left('secrets/a.txt'), same('shown.txt', 'secrets/a.txt')]]);
  });
});

const said = ({ client, chatId }: Begun) => client.chat(chatId).items.flatMap((item) => (item.kind === 'step' && item.title === 'Leave out what was there before the agent began' ? [item.about] : []));

test('work of the agent in such a folder that is on no card is named in the chat, once, also after a restart', async () => {
  let begun = await begin('echo 1 > n.txt', settings);
  tidy();
  // Brings what the user committed into the copy.
  await accepted(begun);
  await begun.say('echo mine > out/new.js');
  expect(results(begun)).toHaveLength(1);
  expect(said(begun)).toEqual([NOTES.join(' ')]);
  await begun.say('echo more > out/other.js');
  begun = await restart(begun.chatId);
  await begun.say('echo more > out/third.js');
  rmSync(copiesRoot, { recursive: true, force: true });
  await begun.say('true');
  expect(said(begun)).toHaveLength(1);
  // On a new card it is named as always.
  await begun.say('echo 2 > m.txt');
  expect(looks(begun)).toEqual([['added m.txt'], NOTES]);
  await begun.say('mv out other');
  expect(looks(begun)).toEqual([['added m.txt'], NOTES.map((note) => note.replace('out/', 'other/'))]);
  expect(said(begun)).toHaveLength(1);
});

test('what the agent only adds to git by force is named in the chat, and not again after a card did', async () => {
  const begun = await begin('git add -f out/app.js local.cfg && git commit -qm "all of it"', settings);
  expect(results(begun)).toEqual([]);
  expect(said(begun)).toEqual([[MADE.replace('them: out/, setup.log', 'it: out/'), COPIED, IN_FOLDER].join(' ')]);
  await begun.say(EMPTY);
  expect(looks(begun)).toEqual([['changed .gitignore'], NOTES]);
  await begun.say('echo mine > out/new.js');
  expect(said(begun)).toHaveLength(1);
});

test('what the agent moves or copies into the copy of another repository is named there, with where it came from', async () => {
  write('other.cfg', `${PRIVATE}more\n`);
  write('.gitignore', `${read('.gitignore')}other.cfg\n`);
  git('commit', '-qam', 'more');
  await begin('true', { ...settings, copies: ['local.cfg', 'other.cfg'] });
  const begun = await beginIn([['shop', 'change']], 'mv local.cfg ../shop/moved.txt; cp other.cfg ../shop/copied.txt; mv out ../shop/built; echo 1 > ../shop/n.txt');
  const FILES = ['added copied.txt', 'added moved.txt', 'added n.txt'];
  const same = 'The same as other.cfg in garden, which Puffin copied from your folder, so look whether others may see it: copied.txt.';
  expect(grouped(begun)).toEqual({ shop: FILES });
  expect(looks(begun)[1]).toEqual([
    'Left out, because the setup made it: built/ (from garden).',
    'What the agent made in this folder stays in its copy: built/ (from garden).',
    same,
    'With what Puffin copied from your folder, because the agent changed or moved it, so look whether others may see it: moved.txt (from garden).',
  ]);
  await begun.say('echo 2 > ../shop/m.txt');
  expect(grouped(begun)).toEqual({ shop: [...FILES, 'added m.txt'].sort() });
  expect(looks(begun)[1]).toContain(same);
  expect(await accept(begun)).toMatchObject({ ok: true });
  // The user has seen them there.
  await begun.say('echo 3 > ../shop/m.txt; echo mine > ../shop/built/mine.js');
  expect(grouped(begun)).toEqual({ shop: ['changed m.txt'] });
});

test('what the agent itself made and git ignored is its own work', async () => {
  const begun = await begin('mkdir -p mine; echo 1 > mine/x.log; echo 2 > mine/y.txt', { setup: 'mkdir -p mine; echo setup > mine/s.log' });
  expect(looks(begun)).toEqual([['added mine/y.txt'], []]);
  await begun.say(EMPTY);
  expect(looks(begun)).toEqual([['added mine/x.log', 'added mine/y.txt', 'changed .gitignore'], ['Left out, because the setup made it: mine/s.log.']]);
});

test('a file that git never ignored and that Puffin copied is no work of the agent, without a setup', async () => {
  write('notes/of mine [1].txt', PRIVATE);
  const begun = await begin('echo 1 > notes/new.txt', { copies: ['notes'] });
  expect(looks(begun)).toEqual([['added notes/new.txt'], ['Left out, because Puffin copied it from your folder: notes/of mine [1].txt.']]);
});

test('a project in a folder of a repository', async () => {
  write('sub/local.cfg', PRIVATE);
  const begun = await begin('echo "# nothing" > ../.gitignore', { setup: 'mkdir -p ../out; echo built > ../out/app.js', copies: ['local.cfg'] }, join(project, 'sub'));
  expect(looks(begun)).toEqual([['changed ../.gitignore'], ['Left out, because the setup made it: ../out/.', COPIED, IN_FOLDER.replace('out/', '../out/')]]);
});

/** As a chat that an earlier version of Puffin began: nothing says what was in its copy. */
function forget(chatId: string) {
  const db = new DatabaseSync(join(data, 'puffin.db'));
  const id = `began-${chatId}`;
  const { body } = db.prepare('select body from checkpoint where id = ?').get(id) as { body: string };
  const old = JSON.parse(body) as { commit: string };
  const commit = git('commit-tree', `${old.commit}^{tree}`, '-p', `${old.commit}^`, '-m', 'Puffin');
  db.prepare('update checkpoint set body = ? where id = ?').run(JSON.stringify({ ...old, commit }), id);
  db.close();
  return old.commit;
}

test('nobody can tell what was there in a chat from before this rule, so it is left out and named', async () => {
  let begun = await begin('echo 1 > n.txt', settings);
  const then = git('for-each-ref', '--format=%(refname) %(objectname)').split('\n').find((line) => line.includes('began-'))!;
  forget(begun.chatId);
  git('update-ref', '-d', then.split(' ')[0]!);
  // Also when that version showed it already.
  rmSync(join(copy(begun).top, '.git/info/exclude'));
  begun = await restart(begun.chatId);
  await begun.say(`echo more >> local.cfg; ${EMPTY}`);
  const notes = ['Left out, because git ignored them when this chat began and Puffin cannot tell who made or changed them: local.cfg, out/, setup.log.', IN_FOLDER];
  expect(looks(begun)).toEqual([['added n.txt', 'changed .gitignore'], notes]);
  rmSync(copiesRoot, { recursive: true, force: true });
  await begun.say('echo 2 > m.txt');
  expect(looks(begun)).toEqual([['added m.txt', 'added n.txt', 'changed .gitignore'], notes]);
  await settled(begun.client, begun.chatId, 3);
});
