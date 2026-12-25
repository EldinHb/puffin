import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, expect, test } from 'vitest';
import type { TopicParams } from '../src/plugin-api/index.ts';
import type { search as contract } from '../src/plugins/search/contract.ts';
import { searchPlugin } from '../src/plugins/search/engine.ts';
import type { Place } from '../src/protocol/index.ts';
import { eventually, firstOf, online, openTrusted, stop, type TestClient } from './engine-client.ts';
import { begin, changesNothing, git, home, project, startReal, write } from './worktree-client.ts';

// Search with the real git.

const s = searchPlugin;
type Question = TopicParams<typeof contract, 'results'>;
let client: TestClient;
let own: Place;

beforeEach(async () => {
  stop();
  await startReal([s]);
  client = await online();
  own = { kind: 'own', repositoryId: firstOf(client, await openTrusted(client, project)).id };
});

async function find(text: string, more: Partial<Question> = {}) {
  const values = await client.watch(s, 'results', { places: [own], text, isPattern: false, matchCase: false, wholeWord: false, only: [], ...more });
  await eventually(() => expect(values.at(-1)?.type).toMatch(/done|wrong/));
  const found = values.flatMap((one) => (one.type === 'found' ? one.found : []));
  return { found, last: values.at(-1)!, lines: found.map(({ path, line, text: shown, matches }) => `${path}:${line} ${matches.map(([from, to]) => shown.slice(from, to)).join('|')}`) };
}

test('it finds the exact places, by path, also in new files, and changes nothing', async () => {
  write('src/a.ts', 'const Apple = 1;\r\nno\nfoo(apple, APPLE);\n');
  write('src/b.ts', 'pineapple é É 😀 apple\n');
  write('node_modules/x.js', 'apple');
  write('.env', 'apple');
  writeFileSync(join(project, 'image'), Buffer.from('apple\0apple'));
  await changesNothing(async () => {
    const { lines, last, found } = await find('apple');
    expect(lines).toEqual(['src/a.ts:1 Apple', 'src/a.ts:3 apple|APPLE', 'src/b.ts:1 apple|apple']);
    expect([found[0]!.text, last]).toEqual(['const Apple = 1;', { type: 'done', isCut: false }]);
    expect((await find('apple', { matchCase: true, wholeWord: true })).lines).toEqual(['src/a.ts:3 apple', 'src/b.ts:1 apple']);
    expect((await find('é')).lines).toEqual(['src/b.ts:1 é|É']);
    expect((await find('nothing like it')).lines).toEqual([]);
  });
});

test('patterns, and what is wrong with them', async () => {
  write('x.txt', 'a.c abc 😀x\n-v (\n');
  expect((await find('a.c')).lines).toEqual(['x.txt:1 a.c']);
  expect((await find('a.c', { isPattern: true })).lines).toEqual(['x.txt:1 a.c|abc']);
  expect((await find('c .x', { isPattern: true })).lines).toEqual(['x.txt:1 c 😀x']);
  expect((await find('.x', { isPattern: true, only: ['x.txt'] })).lines).toEqual(['x.txt:1 😀x']);
  expect((await find('-v (')).lines).toEqual(['x.txt:2 -v (']);
  expect((await find('q*', { isPattern: true })).lines).toEqual([]);
  expect((await find('a(', { isPattern: true })).last).toMatchObject({ type: 'wrong', message: expect.stringMatching(/^missing/) as string });
  expect((await find('a\nb')).last).toMatchObject({ type: 'wrong' });
});

test('only in some files, and never outside the project', async () => {
  for (const path of ['src/a.ts', 'src/deep/b.ts', 'src/c.js', 'd.ts']) write(path, 'here');
  const paths = async (...only: string[]) => (await find('here', { only })).found.map(({ path }) => path);
  expect(await paths('*.ts')).toEqual(['d.ts', 'src/a.ts', 'src/deep/b.ts']);
  expect(await paths('src', '!*.js')).toEqual(['src/a.ts', 'src/deep/b.ts']);
  expect(await paths('!src')).toEqual(['d.ts']);
  for (const one of ['../x', '!../x', '/etc']) expect((await find('here', { only: [one] })).last.type).toBe('wrong');

  const part: Place = { kind: 'own', repositoryId: firstOf(client, await openTrusted(client, join(project, 'src'))).id };
  expect((await find('here', { places: [part] })).lines).toEqual(['a.ts:1 here', 'c.js:1 here', 'deep/b.ts:1 here']);
  for (const name of ['column', 'fullName', 'lineNumber']) git('config', `grep.${name}`, 'true');
  expect((await find('here', { places: [part] })).lines).toEqual(['a.ts:1 here', 'c.js:1 here', 'deep/b.ts:1 here']);
});

test('several places in their order, a folder without git, and the copy of a chat', async () => {
  const plain = join(home, 'plain');
  write('x.txt', 'three\n', plain);
  write('node_modules/x.txt', 'three\n', plain);
  const without: Place = { kind: 'own', repositoryId: firstOf(client, await openTrusted(client, plain)).id };
  const { chatId } = await begin('echo three three > c.txt');
  const copy: Place = { kind: 'copy', chatId, repositoryId: own.repositoryId };
  const { found } = await find('three', { places: [copy, without, own] });
  expect(found.map(({ place, path }) => [place, path])).toEqual([[copy, 'a.txt'], [copy, 'c.txt'], [without, 'x.txt'], [own, 'a.txt']]);
});

test('long lines are cut around the match, and it stops at 5,000 lines', async () => {
  write('min.js', `${'x'.repeat(100_000)}needle${'y'.repeat(100_000)}needle`);
  const { found } = await find('needle');
  expect([found[0]!.text.length, found[0]!.matches]).toEqual([400, [[80, 86]]]);
  write('many.txt', 'many\n'.repeat(5000));
  expect(await find('many').then(({ found, last }) => [found.length, last])).toEqual([5000, { type: 'done', isCut: false }]);
  write('more.txt', 'many\n'.repeat(300_000));
  expect(await find('many').then(({ found, last }) => [found.length, last])).toEqual([5000, { type: 'done', isCut: true }]);
});

test('it starts no program of the project', async () => {
  write('.gitattributes', '*.txt diff=evil filter=evil\n');
  for (const name of ['diff.evil.textconv', 'filter.evil.clean', 'core.fsmonitor', 'core.pager']) git('config', name, `touch '${join(home, 'ran')}'; cat`);
  expect((await find('three')).lines).toEqual(['a.txt:3 three']);
  expect(existsSync(join(home, 'ran'))).toBe(false);
});
