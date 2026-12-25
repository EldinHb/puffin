import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll } from 'vitest';
import type { Take } from '../src/engine/take.ts';
import { gitIn } from './take-project.ts';

// Projects in which names only differ in capitals, or in how their accents are written.

export const room = mkdtempSync(join(realpathSync.native(tmpdir()), 'puffin-names-'));
afterAll(() => rmSync(room, { recursive: true, force: true }));
writeFileSync(join(room, 'Try'), '');
export const isLoose = existsSync(join(room, 'tRY'));

export type Files = Record<string, string>;

/** Made without a folder, because there two such names would be one. */
function commitOf(folder: string, files: Files, parent?: string): string {
  const env = { ...process.env, GIT_INDEX_FILE: join(folder, '.git/index-of-test') };
  const run = (args: string[], input = '') => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: folder, env, input, encoding: 'utf8' }).trim();
  const lines = Object.entries(files).map(([path, text]) => `100644 ${run(['hash-object', '-w', '--stdin'], text)}\t${path}\0`);
  run(['read-tree', '--empty']);
  run(['update-index', '-z', '--index-info'], lines.join(''));
  const commit = run(['commit-tree', run(['write-tree']), ...(parent ? ['-p', parent] : []), '-m', 'c']);
  rmSync(env.GIT_INDEX_FILE);
  return commit;
}

export function projectWith(name: string, before: Files, after: Files): Take {
  const folder = join(room, name);
  mkdirSync(folder);
  gitIn(folder)('init', '-qb', 'main');
  gitIn(folder)('config', 'core.precomposeUnicode', 'false');
  const from = commitOf(folder, before);
  gitIn(folder)('update-ref', 'refs/heads/main', from);
  gitIn(folder)('reset', '-q', '--hard');
  return { repositoryId: 'r', repository: folder, branch: 'main', from, to: commitOf(folder, after, from) };
}

/** By the names that the disk itself gives. */
export const namesIn = (folder: string, path = ''): string[] => readdirSync(join(folder, path), { withFileTypes: true }).flatMap((one) => {
  const name = path ? `${path}/${one.name}` : one.name;
  return name === '.git' ? [] : one.isDirectory() ? namesIn(folder, name) : [name];
}).sort();
export const contentsOf = (folder: string, files: Files) => Object.fromEntries(Object.keys(files).map((path) => [path, existsSync(join(folder, path)) ? readFileSync(join(folder, path), 'utf8') : null]));

const [composed, apart] = ['caf\u00e9', 'cafe\u0301'];
export const cases: Record<string, [Files, Files]> = {
  'a folder': [{ 'src/Foo/a.txt': 'a\n', 'src/Foo/deep/b.txt': 'b\n' }, { 'src/foo/a.txt': 'a\n', 'src/foo/deep/b.txt': 'b\n' }],
  'a folder several levels up, with other content': [{ 'Src/in/deep/a.txt': 'a\n', 'other.txt': 'o\n' }, { 'src/in/deep/a.txt': 'new\n', 'other.txt': 'o\n' }],
  'a folder, by its accents': [{ [`${composed}/a.txt`]: 'a\n' }, { [`${apart}/a.txt`]: 'a\n' }],
  'a file, by its accents and with other content': [{ [`${composed}.txt`]: 'a\n' }, { [`${apart}.txt`]: 'new\n' }],
  'a file and its folder at once': [{ 'Src/Main.txt': 'a\n' }, { 'src/main.txt': 'a\n' }],
  'a file that swaps with another': [{ Foo: 'A\n', bar: 'B\n' }, { foo: 'B\n', bar: 'A\n' }],
  'a folder that becomes a file': [{ 'Foo/a.txt': 'a\n' }, { foo: 'now a file\n' }],
  'a file that becomes a folder': [{ Foo: 'a\n' }, { 'foo/a.txt': 'in it\n' }],
};
