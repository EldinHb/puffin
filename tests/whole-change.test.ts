import { chmodSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { Host } from '../src/plugin-api/index.ts';
import { wholeChange } from '../src/plugins/git/whole-change.ts';
import { gitIn, write } from './worktree-client.ts';

// The change on the card of a review: all of it, as a person can see it, or nothing with the reason.

let top: string;
beforeEach(() => {
  top = mkdtempSync(join(tmpdir(), 'puffin-whole-'));
  gitIn(top, 'init', '-q');
  write('a.ts', Array.from({ length: 30 }, (_, index) => `line ${index + 1}\n`).join(''), top);
  write('gone.md', 'one\n', top);
  write('run.sh', 'true\n', top);
  commit();
});
afterEach(() => rmSync(top, { recursive: true, force: true }));

const commit = () => {
  gitIn(top, 'add', '-A');
  gitIn(top, 'commit', '-qm', 'Work');
};
const host = { git: async (folder: string, args: string[]) => Promise.resolve(gitIn(folder, ...args)), env: () => Promise.resolve({}) } as unknown as Host;
const change = () => {
  commit();
  return wholeChange(host, top, 'HEAD~1', 'HEAD');
};
const same = (old: number, now: number) => ({ kind: 'same', old, new: now, text: `line ${old}` });

test('all of a short change is there, with the lines around it', async () => {
  write('a.ts', Array.from({ length: 30 }, (_, index) => (index === 1 ? 'line two\nand more\n' : index === 24 ? '' : `line ${index + 1}\n`)).join(''), top);
  rmSync(join(top, 'gone.md'));
  write('new "one".md', '@@ -1 +1 @@\n--- a\n\\ no end', top);
  write('empty.md', '', top);
  const { files, not } = await change();
  expect(not).toBeNull();
  expect(files).toEqual([
    { path: 'a.ts', change: 'changed', hunks: [
      [same(1, 1), { kind: 'removed', old: 2, new: null, text: 'line 2' }, { kind: 'added', old: null, new: 2, text: 'line two' }, { kind: 'added', old: null, new: 3, text: 'and more' }, same(3, 4), same(4, 5), same(5, 6)],
      [same(22, 23), same(23, 24), same(24, 25), { kind: 'removed', old: 25, new: null, text: 'line 25' }, same(26, 26), same(27, 27), same(28, 28)],
    ] },
    { path: 'empty.md', change: 'added', hunks: [] },
    { path: 'gone.md', change: 'deleted', hunks: [[{ kind: 'removed', old: 1, new: null, text: 'one' }]] },
    { path: 'new "one".md', change: 'added', hunks: [[{ kind: 'added', old: null, new: 1, text: '@@ -1 +1 @@' }, { kind: 'added', old: null, new: 2, text: '--- a' }, { kind: 'added', old: null, new: 3, text: '\\ no end', hasNoEnd: true }]] },
  ]);
});

test('only the end of the last line can be what changed', async () => {
  write('gone.md', 'one', top);
  expect((await change()).files![0]!.hunks).toEqual([[{ kind: 'removed', old: 1, new: null, text: 'one' }, { kind: 'added', old: null, new: 1, text: 'one', hasNoEnd: true }]]);
});

test.each<[string, string, () => void]>([
  ['101 lines', 'too-long', () => write('b.md', 'x\n'.repeat(101), top)],
  ['a long line', 'too-long', () => write('b.md', `${'x'.repeat(401)}\n`, top)],
  ['long lines together', 'too-long', () => write('b.md', `${'x'.repeat(390)}\n`.repeat(60), top)],
  ['a long line beside the change', 'too-long', () => {
    write('b.md', `${'x'.repeat(401)}\none\n`, top);
    commit();
    write('b.md', `${'x'.repeat(401)}\ntwo\n`, top);
  }],
  ['many files', 'too-long', () => {
    for (let index = 0; index < 31; index++) write(`b${index}.md`, 'x\n', top);
  }],
  ['a file that is no text', 'binary', () => write('b.png', 'a\0b', top)],
  ['a file that the repository calls no text', 'binary', () => {
    write('.gitattributes', '*.ts -diff\n', top);
    write('a.ts', 'evil()\n', top);
  }],
  ['a file that is somewhere else', 'binary', () => write('b.md', 'version https://git-lfs.github.com/spec/v1\noid sha256:1\n', top)],
  ['a link', 'binary', () => symlinkSync('a.ts', join(top, 'b.md'))],
  ['another name', 'renamed', () => gitIn(top, 'mv', 'a.ts', 'b.ts')],
  ['a file that can be run now', 'hidden', () => chmodSync(join(top, 'run.sh'), 0o755)],
  ['a new file that can be run', 'hidden', () => {
    write('b.sh', 'true\n', top);
    chmodSync(join(top, 'b.sh'), 0o755);
  }],
  ['a character that nobody sees', 'hidden', () => write('b.md', 'a\u200Bb\n', top)],
  ['one that some languages need', 'hidden', () => write('locales/fa.json', '"a\u200Cb"\n', top)],
  ['one that turns the order', 'hidden', () => write('b.ts', 'a \u202E b\n', top)],
  ['one in the name', 'hidden', () => write('b\u200B.md', 'x\n', top)],
  ['letters of two alphabets', 'hidden', () => write('b.ts', 'const p\u0430ss = 1;\n', top)],
  ['other ends of lines', 'hidden', () => write('gone.md', 'one\r\ntwo\n', top)],
  ['one in a line that goes', 'hidden', () => {
    write('b.md', 'a \u202E b\n', top);
    commit();
    write('b.md', 'a b\n', top);
  }],
])('with %s nothing is shown: %s', async (_, not, make) => {
  make();
  expect(await change()).toEqual({ files: null, not });
});

test('exactly at the limits it is still there', async () => {
  write('b.md', `${'x'.repeat(100)}\n`.repeat(99) + `${'y'.repeat(400)}\n`, top);
  expect((await change()).files![0]!.hunks[0]).toHaveLength(100);
});

test.each<[string, (diff: string) => string]>([
  ['a file', (diff) => diff.slice(0, diff.indexOf('diff --git a/gone.md'))],
  ['a line', (diff) => diff.replace('+two\n', '')],
  ['a line that was moved out of the change', (diff) => diff.replace('+two\n', ' two\n')],
])('when git leaves out %s, nothing is shown', async (_, cut) => {
  write('a.md', 'one\ntwo\nthree\n', top);
  write('gone.md', 'other\n', top);
  commit();
  const broken = { ...host, git: async (folder: string, args: string[]) => host.git(folder, args).then((text) => (args.includes('--unified=3') ? cut(`${text}\n`) : text)) };
  expect(await wholeChange(broken, top, 'HEAD~1', 'HEAD')).toEqual({ files: null, not: 'not-read' });
});
