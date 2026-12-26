import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type * as Git from '../src/engine/git.ts';
import { LIMITS, withWorkOfSetup } from '../src/engine/setup-notes.ts';

// What the setup and the agent both changed, without an engine. The files are in trees that git makes from a list.

const calls: string[][] = [];
let breaks: string | null = null;
vi.mock('../src/engine/git.ts', async (original) => {
  const real = await original<typeof Git>();
  const git: typeof real.git = (folder, args, options) => {
    calls.push(args);
    return breaks !== null && args.includes(breaks) ? Promise.reject(new Error('no')) : real.git(folder, args, options);
  };
  return { ...real, git };
});

let place: string;
const git = (args: string[], input?: string) => execFileSync('git', args, { cwd: place, encoding: 'utf8', input }).trim();
beforeEach(() => {
  place = mkdtempSync(join(tmpdir(), 'puffin-'));
  git(['init', '-q']);
  calls.length = 0;
  breaks = null;
});
afterEach(() => rmSync(place, { recursive: true }));

type Files = Record<string, string | { mode: string; oid?: string; text?: string }>;
function tree(files: Files): string {
  const contents = Object.entries(files).map(([path, one]) => ({ path, mode: '100644', text: '', oid: undefined, ...(typeof one === 'string' ? { text: one } : one) }));
  // Many in one go, because each program takes a while.
  const open = contents.filter(({ oid }) => !oid);
  open.forEach(({ text }, index) => writeFileSync(join(place, `text-${index}`), text));
  const oids = git(['hash-object', '-w', '--no-filters', '--stdin-paths'], open.map((_, index) => `text-${index}\n`).join('')).split('\n');
  const lines = contents.map((one) => `${one.mode} ${one.oid ?? oids[open.indexOf(one)]}\t${one.path}\n`);
  git(['read-tree', '--empty']);
  git(['update-index', '--add', '--index-info'], lines.join(''));
  return git(['write-tree', '--missing-ok']);
}
const look = (began: Files, setup: Files, result: Files, limits = LIMITS) => {
  const base = tree(began);
  return withWorkOfSetup(place, { began: base, base, setup: tree(setup), result: tree(result) }, limits);
};
const LONG = 'one\ntwo\nthree\nfour\nfive\nsix\n';
const sure = { copied: [], ofMade: [], swapped: [], isUnsure: false };

test('a file above the limit is named without reading it, and the others go by their lines', async () => {
  const large = 'x\n'.repeat(5_000);
  const found = await look(
    { big: large, a: LONG, b: LONG },
    { big: `${large}setup\n`, a: `${LONG}setup\n`, b: `${LONG}setup\n` },
    { big: `${large}agent\n`, a: `${LONG}setup\nagent\n`, b: `${LONG}agent\n` },
    { ...LIMITS, file: 1_000 },
  );
  expect(found).toEqual({ ...sure, changed: ['a', 'big'] });
});

test('past the limit of all files together the largest are named', async () => {
  const files = (more: string) => ({ a: `${LONG}${more}`, b: `${LONG.repeat(20)}${more}` });
  expect(await look(files(''), files('setup\n'), files('agent\n'), { ...LIMITS, all: 200 })).toEqual({ ...sure, changed: ['b'] });
});

test('a binary file is named', async () => {
  expect(await look({ a: 'a\0\n' }, { a: 'a\0\nsetup\n' }, { a: 'a\0\nagent\n' })).toEqual({ ...sure, changed: ['a'] });
});

test('a repository inside this one and a link are never read', async () => {
  const at = (digit: string) => ({ mode: '160000', oid: digit.repeat(40) });
  const to = (text: string) => ({ mode: '120000', text });
  const found = await look({ sub: at('1'), link: to('a'), same: to('a') }, { sub: at('2'), link: to('b'), same: to('b') }, { sub: at('3'), link: to('c'), same: to('b'), new: at('2') });
  expect(found).toEqual({ ...sure, changed: ['same', 'sub'] });
  expect(calls.filter(([command]) => command === 'cat-file')).toEqual([]);
});

test('what the setup made a file of is named when the agent edits it, and not when it is as it was, or a link again', async () => {
  const to = (text: string) => ({ mode: '120000', text });
  const files = (one: Files[string]) => ({ link: one, sub: one });
  const began = { link: to('a'), sub: { mode: '160000', oid: '1'.repeat(40) } };
  expect(await look(began, files('setup\n'), files('setup\nagent\n'))).toEqual({ ...sure, changed: ['link', 'sub'] });
  expect(await look(began, files('setup\n'), files('agent\n'))).toEqual({ ...sure, changed: ['link', 'sub'] });
  expect(await look(began, files('setup\n'), files(to('b')))).toEqual({ ...sure, changed: [] });
  expect(await look(began, files('setup\n'), began)).toEqual({ ...sure, changed: [] });
});

test('1,500 files take as many calls of git as one', async () => {
  const files = (count: number, more: (index: number) => string) => Object.fromEntries(Array.from({ length: count }, (_, index) => [`f${index}`, `${index}\n${LONG}${more(index)}`]));
  const all = async (count: number) => {
    const setup = files(count, () => 'setup\n');
    calls.length = 0;
    const from = files(count, () => '');
    const { changed, isUnsure } = await look(from, setup, { ...files(count, (index) => (index % 2 ? 'setup\nagent\n' : 'agent\n')), 'new-0': setup.f0! });
    expect([changed.length, isUnsure]).toEqual([Math.floor(count / 2), false]);
    return calls.length;
  };
  expect(await all(1_500)).toBe(await all(2));
});

test('copies are found, and when there are too many pairs to compare it says that it is not sure', async () => {
  const began = { a: LONG };
  const setup = { a: `${LONG}setup\n` };
  const result = { a: LONG, copy: `${LONG}setup\nagent\n`, other: 'something else\n' };
  expect(await look(began, setup, result)).toEqual({ changed: [], copied: ['copy'], ofMade: [], swapped: [], isUnsure: false });
  expect(await look(began, setup, result, { ...LIMITS, pairs: 1 })).toMatchObject({ isUnsure: true });
});

test('a large new file makes it unsure only when it can be a copy', async () => {
  const large = 'x\n'.repeat(5_000);
  const limits = { ...LIMITS, file: 1_000 };
  expect(await look({ a: LONG }, { a: `${LONG}setup\n` }, { a: LONG, new: large }, limits)).toEqual({ ...sure, changed: [] });
  expect(await look({ a: large }, { a: `${large}setup\n` }, { a: large, new: large }, limits)).toMatchObject({ isUnsure: true });
});

test.each([['--batch', false], ['diff-tree', true], ['%', false]] as const)('when git fails at %s, what cannot be told is named', async (command, isUnsure) => {
  breaks = command === '%' ? '--batch-check=%(objectname) %(objecttype) %(objectsize)' : command;
  const isAll = command === '%';
  const found = await look({ a: LONG }, { a: `${LONG}setup\n` }, { a: `${LONG}agent\n`, new: 'n\n' });
  expect(found).toEqual({ changed: command === 'diff-tree' ? [] : ['a'], copied: [], ofMade: [], swapped: [], isUnsure: isUnsure || isAll });
});

test('rights that the setup changed are named whatever became of the lines, also in a copy', async () => {
  const runs = (text: string) => ({ mode: '100755', text });
  const line = `${LONG}setup\n`;
  expect(await look({ a: LONG }, { a: runs(line) }, { a: runs(`${LONG}agent\n`), b: runs(`${LONG}agent\n`) })).toEqual({ ...sure, changed: ['a'], copied: ['b'] });
  expect(await look({ a: LONG }, { a: runs(line) }, { a: `${LONG}agent\n` })).toEqual({ ...sure, changed: [] });
  expect(await look({ a: LONG }, { a: runs(LONG) }, { a: LONG, b: runs(LONG), c: LONG })).toEqual({ ...sure, changed: [], copied: ['b'] });
});

test('a file that the setup made and the agent gave another name is named', async () => {
  expect(await look({ a: LONG }, { a: LONG, made: 'made\n' }, { a: LONG, other: 'made\n', own: 'of the agent\n' })).toEqual({ ...sure, changed: [], ofMade: ['other'] });
});

test('a file that the setup made and the agent changed is named, and one that it left alone is not', async () => {
  const runs = { mode: '100755', text: 'c\n' };
  expect(await look({}, { a: 'a\n', b: 'b\n', c: 'c\n', d: 'd\n' }, { a: 'a\nagent\n', b: 'b\n', c: runs })).toEqual({ ...sure, changed: [], ofMade: ['a', 'c'] });
});

test('what the setup left where a folder became a file, or a file a folder, is named only when it is in the result', async () => {
  const began = { a: 'a\n', 'd/x': 'x\n', 'd/y': 'y\n' };
  const setup = { 'a/new': 'made\n', d: 'made\n' };
  expect(await look(began, setup, began)).toEqual({ ...sure, changed: [] });
  expect(await look(began, setup, { ...setup, 'a/own': 'own\n', d: 'made\nown\n' })).toEqual({ ...sure, changed: [], ofMade: ['d'], swapped: ['a', 'a/new', 'd/x', 'd/y'] });
});
