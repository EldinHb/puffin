import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { platform } from 'node:os';
import { join } from 'node:path';
import { beforeEach, expect, test } from 'vitest';
import { filesPlugin } from '../src/plugins/files/engine.ts';
import { decode, encode, withEndsOf, withPlainEnds } from '../src/plugins/files/text.ts';
import type { Place } from '../src/protocol/index.ts';
import { eventually, firstOf, online, openTrusted, stop, type TestClient } from './engine-client.ts';
import { begin, changesNothing, copiesRoot, git, gitIn, home, keptHome, project, read, setCopies, startReal, write } from './worktree-client.ts';
import { Worktrees } from '../src/engine/worktrees.ts';

// Files and the editor, with a real folder, a real git and what the disk says about changes.

const f = filesPlugin;
let client: TestClient;
let own: Place;

const refusal = (work: Promise<unknown>) => work.then(() => 'It worked.', (error: Error) => error.message);
const fileOf = async (path: string, place = own) => (await client.watch(f, 'file', { place, path })).at(-1)!;
const bytes = (path: string) => readFileSync(join(project, path));

beforeEach(async () => {
  stop();
  await startReal([f]);
  client = await online();
  const projectId = await openTrusted(client, project);
  own = { kind: 'own', repositoryId: firstOf(client, projectId).id };
});

test('a folder shows what is in it with what git says, again at every change on the disk or in git', async () => {
  write('.env', 'SECRET');
  write('node_modules/x/index.js', '');
  write('src/new.ts', 'new');
  write('src/deep/other.ts', 'other');
  write('a.txt', 'changed\n');
  symlinkSync('a.txt', join(project, 'link'));
  const top = await client.watch(f, 'folder', { place: own, path: '' });
  const src = await client.watch(f, 'folder', { place: own, path: 'src' });
  const said = () => Object.fromEntries(top.at(-1)!.entries.map(({ name, kind, isIgnored, change }) => [name, `${kind} ${isIgnored ? 'ignored' : change}`]));
  await eventually(() => expect(said()).toEqual({ node_modules: 'folder ignored', src: 'folder added', '.env': 'file ignored', '.gitignore': 'file null', 'a.txt': 'file changed', 'b.txt': 'file null', link: 'link added' }));
  expect(top.at(-1)!.entries.map(({ name }) => name).slice(0, 2)).toEqual(['node_modules', 'src']);
  await eventually(() => expect(src.at(-1)!.entries).toEqual([{ name: 'deep', kind: 'folder', isIgnored: false, change: 'added' }, { name: 'new.ts', kind: 'file', isIgnored: false, change: 'added' }]));

  write('src/later.ts', '');
  await eventually(() => expect(src.at(-1)!.entries.map(({ name }) => name)).toEqual(['deep', 'later.ts', 'new.ts']));
  git('add', '-A');
  git('commit', '-qm', 'all');
  rmSync(join(project, 'src/new.ts'));
  await eventually(() => expect(said()).toMatchObject({ src: 'folder deleted', 'a.txt': 'file null', link: 'link null' }));
  rmSync(join(project, 'src'), { recursive: true });
  await eventually(() => expect(src.at(-1)!.entries).toEqual([]));
});

test('looking changes nothing, and starts no program of the project', async () => {
  write('.gitattributes', '*.txt filter=evil\n');
  git('add', '.');
  git('commit', '-qm', 'filter');
  const look = async () => {
    const top = await client.watch(f, 'folder', { place: own, path: '' });
    await eventually(() => expect(top.at(-1)!.entries.find(({ name }) => name === 'a.txt')!.change).toBe('changed'));
    await fileOf('a.txt');
    await client.call(f, 'find', { place: own, text: 'a' });
  };
  write('a.txt', 'changed\n');
  await changesNothing(look);
  // The git of the test would start them too, so from here on it does not run.
  git('config', 'filter.evil.clean', `touch '${join(home, 'ran')}'; cat`);
  git('config', 'core.fsmonitor', `touch '${join(home, 'ran')}'`);
  write('a.txt', 'changed again\n');
  await look();
  expect(existsSync(join(home, 'ran'))).toBe(false);
});

test('a project that is a part of its repository, and one without git', async () => {
  write('part/src/x.ts', 'x');
  write('elsewhere.txt', 'x');
  const part: Place = { kind: 'own', repositoryId: firstOf(client, await openTrusted(client, join(project, 'part'))).id };
  const inPart = await client.watch(f, 'folder', { place: part, path: 'src' });
  await eventually(() => expect(inPart.at(-1)!.entries).toEqual([{ name: 'x.ts', kind: 'file', isIgnored: false, change: 'added' }]));
  expect((await client.call(f, 'find', { place: part, text: 'x' })).paths).toEqual(['src/x.ts']);
  git('add', '.');
  git('commit', '-qm', 'part');
  await eventually(() => expect(inPart.at(-1)!.entries[0]!.change).toBeNull());

  const plain = join(home, 'plain');
  write('notes/one.txt', 'one', plain);
  write('node_modules/two.txt', 'two', plain);
  const place: Place = { kind: 'own', repositoryId: firstOf(client, await openTrusted(client, plain)).id };
  const top = await client.watch(f, 'folder', { place, path: '' });
  expect(top.at(-1)!.entries.map(({ name, change }) => [name, change])).toEqual([['node_modules', null], ['notes', null]]);
  expect((await client.call(f, 'find', { place, text: 't' })).paths).toEqual(['notes/one.txt']);
  const { undo } = await client.call(f, 'remove', { place, path: 'notes' });
  expect(existsSync(join(plain, 'notes'))).toBe(false);
  await client.call(f, 'bringBack', { undo });
  expect(read('notes/one.txt', plain)).toBe('one');
});

test('finding is by name first, with every word, and leaves out what git ignores or what is gone', async () => {
  for (const path of ['src/engine/chat.ts', 'src/chat/index.ts', 'docs/chats of mine.md', 'src/c-h-a-t.ts', 'node_modules/chat.js', 'gone-chat.ts']) write(path, '');
  git('add', '.');
  rmSync(join(project, 'gone-chat.ts'));
  const find = async (text: string) => (await client.call(f, 'find', { place: own, text })).paths;
  expect(await find('chat')).toEqual(['src/engine/chat.ts', 'docs/chats of mine.md', 'src/chat/index.ts', 'src/c-h-a-t.ts']);
  expect(await find('CHAT engine')).toEqual(['src/engine/chat.ts']);
  expect(await find('nothing like it')).toEqual([]);
});

test('an open file follows the disk, and is null while it is gone', async () => {
  const values = await client.watch(f, 'file', { place: own, path: 'a.txt' });
  expect(values.at(-1)).toMatchObject({ text: 'one\ntwo\nthree\nfour\nfive\n', omitted: null, canWrite: true });
  write('a.txt', 'other');
  await eventually(() => expect(values.at(-1)!.text).toBe('other'));
  rmSync(join(project, 'a.txt'));
  await eventually(() => expect(values.at(-1)).toBeNull());
  write('a.txt', 'again');
  await eventually(() => expect(values.at(-1)!.text).toBe('again'));
  write('b.txt', 'something else');
  chmodSync(join(project, 'a.txt'), 0o444);
  await eventually(() => expect(values.at(-1)!.canWrite).toBe(false));
  expect(values).toHaveLength(5); // Nothing was said about b.txt.
});

test('writing needs the version that was read, and keeps rights, line ends and encoding', async () => {
  writeFileSync(join(project, 'mixed.sh'), '\ufeffone\r\ntwo\nthree\r\nfour', { mode: 0o755 });
  const old = (await fileOf('mixed.sh'));
  expect(old.text).toBe('one\ntwo\nthree\nfour');
  const { version } = await client.call(f, 'write', { place: own, path: 'mixed.sh', text: 'one\ntwo\nnew\nthree\nfour', version: old.version });
  expect(bytes('mixed.sh').toString()).toBe('\ufeffone\r\ntwo\nnew\r\nthree\r\nfour');
  expect(statSync(join(project, 'mixed.sh')).mode & 0o777).toBe(0o755);

  write('mixed.sh', 'by another program');
  expect(await refusal(client.call(f, 'write', { place: own, path: 'mixed.sh', text: 'mine', version }))).toContain('changed on the disk');
  expect(read('mixed.sh')).toBe('by another program');
  rmSync(join(project, 'mixed.sh'));
  expect(await refusal(client.call(f, 'write', { place: own, path: 'mixed.sh', text: 'mine', version }))).toContain('changed on the disk');
  expect(await client.request('callPlugin', { pluginId: 'files', name: 'write', params: { place: own, path: 'b.txt', text: 'mine', version: null } })).toMatchObject({ ok: false, problem: { code: 'file-changed' } });
  expect(read('b.txt')).toBe('b\n');
  await client.call(f, 'write', { place: own, path: 'c.txt', text: 'new\n', version: null });
  expect([read('c.txt'), git('status', '--short')]).toEqual(['new\n', '?? c.txt']);

  write('.puffin-writes-0123', 'half');
  utimesSync(join(project, '.puffin-writes-0123'), 0, 0);
  // Of two that write at the same moment, one wins and the other hears of it.
  const same = (await fileOf('c.txt')).version;
  const both = await Promise.all(['A', 'B'].map((text) => refusal(client.call(f, 'write', { place: own, path: 'c.txt', text, version: same }))));
  expect(both.filter((said) => said === 'It worked.')).toHaveLength(1);
  expect(existsSync(join(project, '.puffin-writes-0123')), 'what a crash left').toBe(false);
  expect(read('c.txt')).toBe(both[0] === 'It worked.' ? 'A' : 'B');
  chmodSync(join(project, 'c.txt'), 0o444);
  const locked = (await fileOf('c.txt'));
  expect(await refusal(client.call(f, 'write', { place: own, path: 'c.txt', text: 'x', version: locked.version }))).toContain('does not let Puffin');
});

test('what is no text or too large is not opened, and other encodings stay what they are', async () => {
  writeFileSync(join(project, 'image'), Buffer.from([1, 0, 2]));
  writeFileSync(join(project, 'large'), Buffer.alloc(5 * 1024 * 1024 + 1, 'a'));
  expect(await fileOf('image')).toMatchObject({ text: null, omitted: 'binary', canWrite: false });
  expect(await fileOf('large')).toMatchObject({ text: null, omitted: 'too-large', canWrite: false });
  for (const [encoding, text] of [['UTF-8', 'é€😀'], ['UTF-8 with BOM', 'é€😀'], ['UTF-16 LE', 'é€😀'], ['UTF-16 BE', 'é€😀'], ['Windows-1252', 'é€“ÿ\u0081']] as const) {
    expect(decode(encode(text, encoding) as Buffer), encoding).toEqual({ text, encoding });
  }
  const every = Buffer.from(Array.from({ length: 255 }, (_, at) => at + 1));
  expect(encode(decode(every)!.text, 'Windows-1252')).toEqual(every);

  writeFileSync(join(project, 'old.txt'), Buffer.from('caf\xe9\r\n', 'latin1'));
  const old = (await fileOf('old.txt'));
  expect(old.text).toBe('café\n');
  expect(await refusal(client.call(f, 'write', { place: own, path: 'old.txt', text: 'café 😀\n', version: old.version }))).toContain('has no “😀”');
  await client.call(f, 'write', { place: own, path: 'old.txt', text: 'café €\n', version: old.version });
  expect(bytes('old.txt')).toEqual(Buffer.from('caf\xe9 \x80\r\n', 'latin1'));
});

test('line ends of lines that stayed do not change', async () => {
  expect(await withEndsOf('a\r\nb\r\n', 'a\nx\nb\n')).toBe('a\r\nx\r\nb\r\n');
  expect(await withEndsOf('a\nb\r\nc\n', 'a\nb\nc\nd\n')).toBe('a\nb\r\nc\nd\n');
  expect(await withEndsOf('a\nb\r\nc\nd', 'b\nc\nd')).toBe('b\r\nc\nd');
  expect(await withEndsOf('', 'a\nb')).toBe('a\nb');
  expect(await withEndsOf('a\rb\r', 'a\nb\nc\n')).toBe('a\rb\rc\r');
  // Two edits, and what is between them stays. A line in the place of another gets its end.
  expect(await withEndsOf('a\r\nb\nc\r\nd\ne\r\n', 'A\nb\nc\nd\nE\n')).toBe('A\r\nb\nc\r\nd\nE\r\n');
  expect(await withEndsOf('a\nb\r\nc\n}\r\n}\ne\n', 'new\na\nB\nc\n}\n}\nE\n')).toBe('new\na\nB\r\nc\n}\r\n}\nE\n');
  expect(await withEndsOf('}\r\n}\nx\r\n}\n', '}\n}\nnew\nx\n}\n')).toBe('}\r\n}\nnew\nx\r\n}\n');
});

test('in a large text with both line ends every line that stays keeps its own, whatever changes around it', async () => {
  let seed = 7;
  const random = (below: number) => (seed = (seed * 48271) % 2147483647) % below;
  for (const size of [5, 40, 400, 30_000]) for (let round = 0; round < (size > 1000 ? 2 : 60); round++) {
    const old = Array.from({ length: size }, (_, at) => ({ text: `line ${at}`, end: random(2) ? '\r\n' : '\n' }));
    const next = old.flatMap((one, at) => {
      const what = random(12);
      if (what === 0) return [];
      if (what === 1) return [{ text: `added at ${at}`, end: null }, one];
      return [what === 2 ? { text: `other ${at}`, end: null } : one];
    });
    const lines = (await withEndsOf(old.map(({ text, end }) => text + end).join(''), next.map(({ text }) => `${text}\n`).join('')))!.split(/(?<=\n)/);
    expect(lines).toHaveLength(next.length);
    next.forEach(({ text, end }, at) => end && expect(lines[at]).toBe(text + end));
  }
});

test('lines that are there more than once keep their ends too, also far between two edits and with one that moved', async () => {
  let seed = 3;
  const random = (below: number) => (seed = (seed * 48271) % 2147483647) % below;
  const rows = Array.from({ length: 4999 }, () => ({ text: `${random(5)},${random(9)},x`, end: random(3) ? '\n' : '\r\n' }));
  const save = (next: typeof rows) => withEndsOf(rows.map(({ text, end }) => text + end).join(''), next.map(({ text }) => `${text}\n`).join(''));
  const written = (next: typeof rows) => next.map(({ text, end }) => text + end).join('');
  const edited = rows.flatMap((one, at) => (at === 3 ? [] : at === 4990 ? [{ text: 'new', end: '\n' }, one] : [one]));
  expect(await save(edited)).toBe(written(edited));
  // Half of it goes, and something else changes at the end.
  const less = [...rows.slice(0, 100), ...rows.slice(2600, 4990), { text: 'other', end: rows[4990]!.end }, ...rows.slice(4991)];
  expect(await save(less)).toBe(written(less));
  // Every row with a 3 in it becomes another one.
  const replaced = rows.map((one) => ({ ...one, text: one.text.replaceAll('3', 'three') }));
  expect(await save(replaced)).toBe(written(replaced));
  // The only line that is there once moves from the first to the last place.
  const first = { text: 'only once', end: '\r\n' };
  const moved = (await withEndsOf(written([first, ...rows]), [...rows, first].map(({ text }) => `${text}\n`).join('')))!;
  expect(moved.startsWith(written(rows))).toBe(true);
});

test('whatever line ends a file has, and wherever empty lines come, it reads back as the text in the editor', async () => {
  expect(await withEndsOf('one\rtwo\nthree\n', 'one\n\ntwo\nthree\n')).toBe('one\r\rtwo\nthree\n');
  let seed = 11;
  const random = (below: number) => (seed = (seed * 48271) % 2147483647) % below;
  for (let round = 0; round < 5000; round++) {
    const line = () => ['', '', 'a', 'b', `line ${random(9)}`][random(5)]!;
    const old = Array.from({ length: 1 + random(12) }, () => line() + ['\n', '\r\n', '\r'][random(3)]!).join('') + line();
    const next = withPlainEnds(old).split('\n').flatMap((one) => [[one], [one], [one], [], [one, line()], [line()], [one, '', '']][random(7)]!).join('\n');
    expect(withPlainEnds((await withEndsOf(old, next))!), JSON.stringify([old, next])).toBe(next);
  }
});

test('a text that would read back as another one is refused, and the file stays', async () => {
  // In Windows-1252 these two characters are the same bytes as an é in UTF-8.
  writeFileSync(join(project, 'old.txt'), Buffer.from('caf\xe9\n', 'latin1'));
  const { version } = await fileOf('old.txt');
  expect(await refusal(client.call(f, 'write', { place: own, path: 'old.txt', text: 'cafÃ©\n', version }))).toContain('would not read back as the text you have');
  expect(bytes('old.txt')).toEqual(Buffer.from('caf\xe9\n', 'latin1'));
  expect(await refusal(client.call(f, 'write', { place: own, path: 'half.txt', text: 'half \ud83d', version: null }))).toContain('would not read back');
  expect(existsSync(join(project, 'half.txt'))).toBe(false);
});

test('a text that takes too long to compare is refused and stays, and nothing waits long for it', async () => {
  let seed = 5;
  const random = (below: number) => (seed = (seed * 48271) % 2147483647) % below;
  const some = (count: number) => Array.from({ length: count }, () => 'abcdefgh'[random(8)]!);
  const old = some(1_200_000).map((line, at) => line + (at % 2 ? '\n' : '\r\n')).join('').slice(0, 3_000_000);
  writeFileSync(join(project, 'large.csv'), old);
  const { version } = await fileOf('large.csv');
  const text = some(1_200_000).join('\n');
  let turns = 0;
  const clock = setInterval(() => turns++, 1);
  expect(await withEndsOf(old, text)).toBeNull();
  clearInterval(clock);
  expect(turns).toBeGreaterThan(10); // Everything else in the engine goes on in between.
  expect(await refusal(client.call(f, 'write', { place: own, path: 'large.csv', text, version }))).toContain('more than one kind of line end, and too much changed in it at once');
  expect(bytes('large.csv').toString()).toBe(old);
});

test.skipIf(platform() !== 'darwin')('a save keeps tags, rights and the other names of a file', async () => {
  const tag = 'com.apple.metadata:_kMDItemUserTags';
  const save = async (path: string, text: string) => client.call(f, 'write', { place: own, path, text, version: (await fileOf(path)).version });
  execFileSync('xattr', ['-w', tag, 'Red', join(project, 'a.txt')]);
  execFileSync('chmod', ['g+s', join(project, 'a.txt')]);
  const { mode } = statSync(join(project, 'a.txt'));
  expect(mode & 0o2000).toBe(0o2000);
  await save('a.txt', 'mine\n');
  expect(execFileSync('xattr', ['-p', tag, join(project, 'a.txt')], { encoding: 'utf8' }).trim()).toBe('Red');
  expect(statSync(join(project, 'a.txt')).mode).toBe(mode);

  linkSync(join(project, 'a.txt'), join(project, 'too.txt'));
  for (const text of ['much longer than it was before\n', 'short\n']) {
    await save('a.txt', text);
    expect([read('a.txt'), read('too.txt')]).toEqual([text, text]);
  }
  expect(statSync(join(project, 'too.txt')).nlink).toBe(2);
});

test('a file that became a folder is said as such', async () => {
  const { version } = await fileOf('a.txt');
  rmSync(join(project, 'a.txt'));
  mkdirSync(join(project, 'a.txt'));
  expect(await refusal(client.call(f, 'write', { place: own, path: 'a.txt', text: 'mine', version }))).toBe('a.txt is a folder now. Nothing was changed.');
});

test('nothing leaves the folder, touches git itself, or goes over something else', async () => {
  const secret = join(home, 'secret');
  write('x.txt', 'secret', secret);
  symlinkSync(secret, join(project, 'out'));
  symlinkSync(join(secret, 'x.txt'), join(project, 'out.txt'));
  const others = join(home, 'garden-2');
  write('x.txt', 'other', others);
  await changesNothing(async () => {
    for (const path of ['../secret/x.txt', 'out/x.txt', 'out.txt', '.git/config', '.GIT/config', '/etc/hosts', 'src/../../secret/x.txt', '../garden-2/x.txt', './a.txt']) {
      expect(await refusal(client.watch(f, 'file', { place: own, path })), path).not.toBe('It worked.');
      const calls = [
        () => client.call(f, 'write', { place: own, path, text: 'mine', version: null }), () => client.call(f, 'write', { place: own, path, text: 'mine', version: 'x' }),
        () => client.call(f, 'move', { place: own, path: 'b.txt', to: path }), () => client.call(f, 'makeFolder', { place: own, path: `${path}-new/x` }),
      ];
      for (const call of calls) expect(await refusal(call()), path).not.toBe('It worked.');
      // A link itself may go; what it leads to stays.
      if (path !== 'out.txt') expect(await refusal(client.call(f, 'remove', { place: own, path })), path).not.toBe('It worked.');
    }
    for (const to of ['a.txt', 'out', 'missing/b.txt', 'b.txt/x']) expect(await refusal(client.call(f, 'move', { place: own, path: 'b.txt', to })), to).not.toBe('It worked.');
    expect(await refusal(client.call(f, 'makeFolder', { place: own, path: 'a.txt' }))).toContain('there already');
  }, [project, secret, others]);
});

test('a file or folder moves with its rights, also when only its capitals change', async () => {
  write('Docs/one.md', 'one');
  chmodSync(join(project, 'Docs/one.md'), 0o600);
  await client.call(f, 'move', { place: own, path: 'Docs', to: 'docs' });
  await client.call(f, 'makeFolder', { place: own, path: 'more' });
  await client.call(f, 'move', { place: own, path: 'docs', to: 'more/docs' });
  expect(read('more/docs/one.md')).toBe('one');
  expect(statSync(join(project, 'more/docs/one.md')).mode & 0o777).toBe(0o600);
  expect(await refusal(client.call(f, 'move', { place: own, path: 'more', to: 'more/docs/more' }))).toContain('cannot go there');
  // Two names of one file are still two files.
  linkSync(join(project, 'b.txt'), join(project, 'c.txt'));
  expect(await refusal(client.call(f, 'move', { place: own, path: 'b.txt', to: 'c.txt' }))).toContain('there already');
  expect(existsSync(join(project, 'b.txt'))).toBe(true);
});

test('what is removed comes back as it was, also after a restart, and never over something new', async () => {
  write('src/run.sh', 'run');
  chmodSync(join(project, 'src/run.sh'), 0o755);
  symlinkSync('/nowhere', join(project, 'src/link'));
  const { undo } = await client.call(f, 'remove', { place: own, path: 'src' });
  expect(existsSync(join(project, 'src'))).toBe(false);
  expect(git('status', '--short')).toBe('');
  stop();
  await startReal([f]);
  client = await online();
  write('src', 'a file now');
  expect(await refusal(client.call(f, 'bringBack', { undo }))).toContain('there already');
  expect(read('src')).toBe('a file now');
  rmSync(join(project, 'src'));
  await client.call(f, 'bringBack', { undo });
  expect(read('src/run.sh')).toBe('run');
  expect([statSync(join(project, 'src/run.sh')).mode & 0o777, lstatSync(join(project, 'src/link')).isSymbolicLink()]).toEqual([0o755, true]);
  expect((await client.ask('listKept', {})).kept).toEqual([]);
  expect(await refusal(client.call(f, 'bringBack', { undo }))).toContain('does not have this');

  const inFolder = await client.call(f, 'remove', { place: own, path: 'src/run.sh' });
  rmSync(join(project, 'src'), { recursive: true });
  await client.call(f, 'bringBack', inFolder);
  expect(read('src/run.sh')).toBe('run');
});

test('a copy can be read and followed but not changed, and says so when it is gone', async () => {
  stop();
  let copies!: Worktrees;
  setCopies((store, queue) => (copies = new Worktrees(store, copiesRoot, keptHome, queue)));
  await startReal([f]);
  const begun = await begin('echo agent > a.txt; echo new > new.txt');
  client = begun.client;
  const place: Place = { kind: 'copy', chatId: begun.chatId, repositoryId: firstOf(client).id };
  const values = await client.watch(f, 'file', { place, path: 'a.txt' });
  expect(values.at(-1)).toMatchObject({ text: 'agent\n', canWrite: false });
  const top = await client.watch(f, 'folder', { place, path: '' });
  await eventually(() => expect(top.at(-1)!.entries.find(({ name }) => name === 'new.txt')!.change).toBe('added'));
  const { folder } = client.chat(begun.chatId).chat.repositories[0]!.worktree!;
  const before = read('a.txt', folder);
  await changesNothing(async () => {
    for (const call of [
      () => client.call(f, 'write', { place, path: 'a.txt', text: 'mine', version: values.at(-1)!.version }), () => client.call(f, 'remove', { place, path: 'a.txt' }),
      () => client.call(f, 'move', { place, path: 'a.txt', to: 'z.txt' }), () => client.call(f, 'makeFolder', { place, path: 'z' }),
    ]) expect(await refusal(call())).toContain('files of the chat');
  });
  expect([read('a.txt', folder), gitIn(folder, 'status', '--short')]).toEqual([before, ' M a.txt\n?? new.txt']);
  await begun.say('echo more > a.txt');
  await eventually(() => expect(values.at(-1)!.text).toBe('more\n'));

  // Put away as after two weeks: who follows it gets it back.
  await copies.park(client.chat(begun.chatId).chat);
  const isThere = () => client.chat(begun.chatId).chat.repositories[0]!.worktree!.isReady && existsSync(join(folder, 'a.txt'));
  await eventually(() => expect(isThere()).toBe(true));
  write('a.txt', 'seen\n', folder); // As its agent would.
  await eventually(() => expect(values.at(-1)!.text).toBe('seen\n'));
  await client.ask('removeChat', { chatId: begun.chatId });
  renameSync(folder, `${folder}-gone`);
  await eventually(() => expect(client.messages.findLast(({ type }) => type === 'plugin-ended')).toMatchObject({ problem: { message: expect.any(String) as string } }));
  mkdirSync(folder); // For the end of the test.
  expect(gitIn(project, 'status', '--short')).toBe('');
});
