import { execFileSync } from 'node:child_process';
import { existsSync, renameSync, rmSync, symlinkSync, truncateSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import { LIMITS } from '../src/engine/from-before.ts';
import { Worktrees } from '../src/engine/worktrees.ts';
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

  const most = { ...LIMITS };
  function limit(to: Partial<typeof LIMITS>) {
    onTestFinished(() => void Object.assign(LIMITS, most));
    Object.assign(LIMITS, to);
  }

  test('with too many files only the folder is known', async () => {
    limit({ files: 2 });
    const begun = await begin(EMPTY, inFolder);
    expect(looks(begun)).toEqual([['changed .gitignore'], [MADE, left('secrets/'), 'What the agent made in these folders stays in its copy: out/, secrets/.']]);
  });

  test('with too many files what is moved or copied out of it is found by its content', async () => {
    limit({ files: 2 });
    const begun = await begin('mv secrets/a.txt moved.txt; cp secrets/deep/b.txt copy.txt; echo "of the agent itself" > own.txt; cp own.txt secrets/own.txt', inFolder);
    const files = ['added copy.txt', 'added moved.txt', 'added own.txt'];
    const notes = ['The same as files that Puffin copied from your folder, so look whether others may see them: copy.txt, moved.txt. Those are secrets/deep/b.txt, secrets/a.txt.'];
    expect(looks(begun)).toEqual([files, notes]);
    // Also what only the copy still has.
    write('secrets/deep/c.txt', 'the user changed this one since\n');
    await begun.say('cp secrets/deep/c.txt last.txt');
    expect(looks(begun)[1]).toEqual(['The same as files that Puffin copied from your folder, so look whether others may see them: copy.txt, last.txt, moved.txt. Those are secrets/deep/b.txt, secrets/deep/c.txt, secrets/a.txt.']);
    await begun.say('rm last.txt');
    rmSync(copiesRoot, { recursive: true, force: true });
    await begun.say('echo 1 > n.txt');
    expect(looks(begun)).toEqual([['added copy.txt', 'added moved.txt', 'added n.txt', 'added own.txt'], notes]);
  });

  test('the note says so when there was no time to compare everything, or a part of it cannot be read', async () => {
    limit({ files: 2, time: 0 });
    const begun = await begin('cp secrets/a.txt shown.txt', inFolder);
    const partly = 'Puffin could not compare this work with everything in secrets/, which it copied from your folder, so look whether something in it comes from there.';
    expect(looks(begun)).toEqual([['added shown.txt'], [partly]]);
    LIMITS.time = most.time;
    await begun.say('echo "of the agent itself" > own.txt');
    expect(looks(begun)[1]).toEqual([same('shown.txt', 'secrets/a.txt')]);
    // Without the folder of the user, the one in the copy still says it.
    rmSync(join(project, 'secrets'), { recursive: true });
    await begun.say('echo "and more of the agent" > more.txt');
    expect(looks(begun)[1]).toEqual([same('shown.txt', 'secrets/a.txt')]);
  });

  test('a file that is only in a cloud is not downloaded, and the card says that it was not compared', async () => {
    limit({ files: 2 });
    // It has a size, and nothing on this disk.
    write('secrets/away.txt', '');
    truncateSync(join(project, 'secrets/away.txt'), 23);
    const begun = await begin('echo "and as long as a cloud" > last.txt', inFolder);
    expect(looks(begun)).toEqual([['added last.txt'], ['Puffin could not compare this work with everything in secrets/, which it copied from your folder, so look whether something in it comes from there.']]);
  });

  test('a large folder is compared as it is now, however often Puffin looked at it', async () => {
    limit({ files: 2 });
    const begun = await begin('echo "a first line of work of the agent" > first.txt', inFolder);
    // The copy still has the old words, and the agent can read the new ones too.
    write('secrets/a.txt', 'other and longer private words of the user since then\n');
    await begun.say(`cp secrets/a.txt old.txt; cp ${project}/secrets/a.txt new.txt`);
    expect(looks(begun)).toEqual([['added first.txt', 'added new.txt', 'added old.txt'], [same('new.txt, old.txt', 'secrets/a.txt')]]);
    // Nor is a link followed that the agent puts there afterwards.
    write('../elsewhere/a.txt', read('secrets/a.txt', copy(begun).folder));
    rmSync(join(project, 'secrets'), { recursive: true });
    await begun.say(`rm -r secrets new.txt; ln -s ${join(project, '../elsewhere')} secrets`);
    expect(looks(begun)[1]!.filter((note) => note.startsWith('The same'))).toEqual([]);
  });

  /** The agent does this, and the user something else once it began. */
  async function during(begun: Begun, does: string, meanwhile: () => void) {
    const count = begun.client.chat(begun.chatId).turns.length;
    await begun.client.ask('sendMessage', { chatId: begun.chatId, text: `touch ${data}/began; until [ -e ${data}/go ]; do sleep 0.05; done; ${does}` });
    await eventually(() => expect(existsSync(join(data, 'began'))).toBe(true));
    meanwhile();
    write(join(data, 'go'), '', '/');
    await settled(begun.client, begun.chatId, count + 1);
    for (const name of ['began', 'go']) rmSync(join(data, name));
  }
  const NEWER = 'other and much longer private words of the user, from during the turn\n';
  const FIRST = 'echo "a first line of work of the agent" > first.txt';

  test('a file that is moved out of a large folder and changed is named, also after a restart', async () => {
    limit({ files: 2 });
    let begun = await begin('mv secrets/a.txt moved.txt; echo "and one more line" >> moved.txt; mv secrets/deep/b.txt same.txt; mv secrets/deep/c.txt sub/a.txt; echo "and one more" >> sub/a.txt', inFolder);
    const files = ['added moved.txt', 'added same.txt', 'changed sub/a.txt'];
    expect(looks(begun)).toEqual([files, [same('same.txt', 'secrets/deep/b.txt'), other('moved.txt, sub/a.txt')]]);
    begun = await restart(begun.chatId);
    for (const [at, name] of ['one.txt', 'two.txt'].entries()) {
      await begun.say(`echo "work of the agent itself" > ${name}`);
      expect(looks(begun)[1], String(at)).toEqual([same('same.txt', 'secrets/deep/b.txt'), expect.stringContaining('moved.txt, sub/a.txt')]);
    }
    await begun.say('echo "and changed" >> same.txt');
    expect(looks(begun)[1]).toEqual([expect.stringContaining('moved.txt, same.txt, sub/a.txt')]);
  });

  const partlySeen = 'Puffin could not compare this work with everything in secrets/, which it copied from your folder, so look whether something in it comes from there.';
  test('what the agent moved out in a turn that an end of the engine broke off is not silent', async () => {
    limit({ files: 2 });
    let begun = await begin(FIRST, inFolder);
    await begun.client.ask('sendMessage', { chatId: begun.chatId, text: `mv secrets/a.txt moved.txt; echo "and one more line" >> moved.txt; touch ${data}/began; sleep 30` });
    await eventually(() => expect(existsSync(join(data, 'began'))).toBe(true));
    begun = await restart(begun.chatId);
    await eventually(() => expect(looks(begun)).toEqual([['added first.txt', 'added moved.txt'], [partlySeen]]));
    // It stays named, also when nobody can see any more how old the file is, and what the agent makes itself is not meant.
    const named = 'With what the agent did not make itself but changed or moved: it was in the copy before it began: moved.txt.';
    await begun.say('echo "work of the agent itself" > own.txt');
    expect(looks(begun)).toEqual([['added first.txt', 'added moved.txt', 'added own.txt'], [named]]);
    rmSync(copiesRoot, { recursive: true, force: true });
    await begun.say('echo "more of the agent itself" > more.txt');
    expect(looks(begun)[1]).toEqual([named]);
  });

  test('a file of the project that is changed in place or gets another name is not taken for a private one after a restart', async () => {
    limit({ files: 2 });
    let begun = await begin('echo "more by the agent" >> a.txt; echo "more by the agent" >> sub/a.txt; git commit -qam "by the agent"', inFolder);
    const { [1]: before } = looks(begun);
    expect(before).toEqual([]);
    begun = await restart(begun.chatId);
    // One that git has with the new content since, one that is changed again, and one under another name.
    await begun.say('echo "and more" >> a.txt; git mv b.txt c.txt; echo "and more by the agent" >> c.txt');
    expect(looks(begun)[1]).toEqual([]);
    await begun.say('echo "work of the agent itself" > own.txt');
    expect(looks(begun)[1]).toEqual([]);
  });

  test.each([
    ['stages', 'git add a.txt'],
    ['commits', 'git commit -qam "by the agent"'],
  ])('nor one that the agent changes in place and %s in the same turn', async (_, then) => {
    limit({ files: 2 });
    const begun = await restart((await begin('echo "a first line of work" > first.txt', inFolder)).chatId);
    await begun.say(`echo "one more line by the agent itself" >> a.txt; ${then}`);
    expect(looks(begun)[1]).toEqual([]);
    await begun.say('echo "work of the agent itself" > own.txt');
    expect(looks(begun)[1]).toEqual([]);
  });

  test('a private file that is moved over one of the project after a restart is named, also when git was told of it', async () => {
    limit({ files: 2 });
    let begun = await begin(FIRST, inFolder);
    await begun.client.ask('sendMessage', { chatId: begun.chatId, text: `mv secrets/a.txt a.txt; echo "and one more line" >> a.txt; mv secrets/deep/b.txt b.txt; echo "and one more line" >> b.txt; git add b.txt; touch ${data}/began; sleep 30` });
    await eventually(() => expect(existsSync(join(data, 'began'))).toBe(true));
    begun = await restart(begun.chatId);
    await eventually(() => expect(looks(begun)[1]).toEqual([partlySeen]));
    await begun.say('echo "work of the agent itself" > own.txt');
    expect(looks(begun)[1]).toEqual(['With what the agent did not make itself but changed or moved: they were in the copy before it began: a.txt, b.txt.']);
  });

  test('a large folder for which there was no time at first is gone through further in the next turn', async () => {
    limit({ files: 2, time: 0 });
    const begun = await begin(FIRST, inFolder);
    LIMITS.time = most.time;
    await begun.say('mv secrets/a.txt moved.txt; echo "and one more line" >> moved.txt');
    expect(looks(begun)).toEqual([['added first.txt', 'added moved.txt'], [other('moved.txt')]]);
  });

  test('a file is known when the user changes or adds it while the agent works', async () => {
    limit({ files: 2 });
    const begun = await begin(FIRST, inFolder);
    await during(begun, `cp ${project}/secrets/a.txt changed.txt; cp ${project}/secrets/added.txt added.txt; mv secrets/a.txt moved.txt`, () => {
      write('secrets/a.txt', NEWER);
      write('secrets/added.txt', `${NEWER}and more\n`);
    });
    expect(looks(begun)).toEqual([['added added.txt', 'added changed.txt', 'added first.txt', 'added moved.txt'], [
      'The same as files that Puffin copied from your folder, so look whether others may see them: added.txt, changed.txt. Those are secrets/added.txt, secrets/a.txt.',
      other('moved.txt'),
    ]]);
  });

  test('the folder of the user can be away when the turn begins', async () => {
    limit({ files: 2 });
    const begun = await begin(FIRST, inFolder);
    write('secrets/a.txt', NEWER);
    renameSync(join(project, 'secrets'), join(project, '../away'));
    await during(begun, `cp ${project}/secrets/a.txt copy.txt`, () => renameSync(join(project, '../away'), join(project, 'secrets')));
    expect(looks(begun)[1]).toEqual([same('copy.txt', 'secrets/a.txt')]);
  });

  test('a fault in going through the folder does not stop the turn', async () => {
    limit({ files: 2 });
    const begun = await begin(FIRST, inFolder);
    vi.spyOn(Worktrees.prototype as unknown as { walkLarge: () => Promise<void> }, 'walkLarge').mockRejectedValueOnce(new Error('a fault'));
    onTestFinished(() => void vi.restoreAllMocks());
    await begun.say('cp secrets/a.txt copy.txt');
    expect(looks(begun)).toEqual([['added copy.txt', 'added first.txt'], [same('copy.txt', 'secrets/a.txt')]]);
  });

  test('what is in the copy of a chat that works stays remembered, however many others work meanwhile', async () => {
    limit({ files: 2, chats: 1 });
    const begun = await begin(FIRST, inFolder);
    const { projectId } = begun.client.chat(begun.chatId).chat;
    await during(begun, 'mv secrets/a.txt moved.txt; echo "and one more line" >> moved.txt', () => {});
    expect(looks(begun)[1]).toEqual([other('moved.txt')]);
    const count = begun.client.chat(begun.chatId).turns.length;
    await begun.client.ask('sendMessage', { chatId: begun.chatId, text: `until [ -e ${data}/go ]; do sleep 0.05; done; mv secrets/deep/b.txt more.txt; echo "and one more line" >> more.txt` });
    for (const name of ['one', 'two', 'three']) {
      const { chatId } = await begun.client.ask('startChat', { projectId, agentId: 'fake', modelId: 'fake-large', effortId: 'high', text: `echo ${name} > ${name}.txt` });
      await settled(begun.client, chatId, 1);
    }
    write(join(data, 'go'), '', '/');
    await settled(begun.client, begun.chatId, count + 1);
    expect(looks(begun)[1]).toEqual([other('more.txt, moved.txt')]);
  });

  test('a link that leads out of the project is not followed', async () => {
    limit({ files: 2 });
    const begun = await begin('true', inFolder);
    rmSync(join(project, 'secrets'), { recursive: true });
    write('../elsewhere/x.txt', 'something of the user that nobody chose\n');
    symlinkSync(join(project, '../elsewhere'), join(project, 'secrets'));
    await begun.say('echo "something of the user that nobody chose" > x.txt');
    expect(looks(begun)).toEqual([['added x.txt'], []]);
  });

  test('a large folder does not take the room of a small one', async () => {
    limit({ files: 5 });
    write('.gitignore', `${read('.gitignore')}aaa/\n`);
    git('commit', '-qam', 'more');
    for (const name of ['1', '2', '3', '4']) write(`aaa/${name}.txt`, `${PRIVATE}${name}\n`);
    // Puffin only knows a file that is moved and changed when it is on the list itself.
    const begun = await begin('echo more >> secrets/a.txt; mv secrets/a.txt shown.txt; cp aaa/1.txt one.txt', { ...inFolder, copies: ['aaa', 'secrets'] });
    expect(looks(begun)).toEqual([['added one.txt', 'added shown.txt'], [same('one.txt', 'aaa/1.txt'), other('shown.txt')]]);
  });

  test('a folder in it that cannot be read stops nothing', async () => {
    const begun = await begin('cp secrets/a.txt shown.txt; chmod 700 secrets/closed', { ...inFolder, setup: 'mkdir secrets/closed; chmod 000 secrets/closed' });
    expect(looks(begun)).toEqual([['added shown.txt'], [same('shown.txt', 'secrets/a.txt')]]);
  });

  test('from a large folder in the copy of another repository', async () => {
    limit({ files: 2 });
    await begin('true', inFolder);
    const begun = await beginIn([['shop', 'change']], 'cp secrets/a.txt ../shop/shown.txt');
    expect(grouped(begun)).toEqual({ shop: ['added shown.txt'] });
    expect(looks(begun)[1]).toEqual([same('shown.txt', 'secrets/a.txt in garden')]);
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

test('a folder from the copy of another repository stays known when that copy is made again', async () => {
  await begin('true', settings);
  const begun = await beginIn([['shop', 'change']], 'mv out ../shop/built; echo 1 > ../shop/n.txt');
  rmSync(copy(begun).top, { recursive: true });
  await begun.say('mv ../shop/built ../shop/other; echo 2 > ../shop/m.txt');
  expect(grouped(begun)).toEqual({ shop: ['added m.txt', 'added n.txt'] });
  expect(looks(begun)[1]).toContain('Left out, because the setup made it: other/ (from garden).');
});

test('a copied file with other ends of lines than git keeps is known, also when the copy is gone', async () => {
  write('.gitattributes', '* text=auto\n');
  git('add', '.');
  git('commit', '-qm', 'attributes');
  write('local.cfg', 'the private words\r\nof the user\r\n');
  const begun = await begin('cp local.cfg shown.txt', settings);
  const notes = ['The same as local.cfg, which Puffin copied from your folder, so look whether others may see it: shown.txt.'];
  expect(looks(begun)).toEqual([['added shown.txt'], notes]);
  rmSync(copiesRoot, { recursive: true, force: true });
  await begun.say('echo 1 > n.txt');
  expect(looks(begun)).toEqual([['added n.txt', 'added shown.txt'], notes]);
});

test('after a rewind to before the step that said it, it is said again', async () => {
  const begun = await begin('echo 1 > n.txt', settings);
  tidy();
  await accepted(begun);
  await begun.say('echo mine > out/new.js');
  expect(said(begun)).toHaveLength(1);
  const { turns } = begun.client.chat(begun.chatId);
  await begun.client.ask('rewind', { chatId: begun.chatId, turnId: turns.at(-1)!.id });
  await eventually(() => expect(said(begun)).toEqual([]));
  await begun.say('echo mine > out/new.js');
  expect(said(begun)).toHaveLength(1);
  await begun.say('echo more > out/more.js');
  expect(said(begun)).toHaveLength(1);
});

test('when Puffin cannot remember that it said it, the turn keeps its result', async () => {
  const spy = vi.spyOn(Worktrees.prototype, 'markSaid').mockRejectedValue(new Error('no room'));
  onTestFinished(() => spy.mockRestore());
  const begun = await begin(EMPTY, settings);
  expect(spy).toHaveBeenCalled();
  expect(looks(begun)).toEqual([['changed .gitignore'], NOTES]);
  expect(begun.client.chat(begun.chatId).turns.at(-1)).toMatchObject({ state: 'done', problem: null });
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
