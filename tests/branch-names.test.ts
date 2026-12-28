import { execFileSync } from 'node:child_process';
import { expect, test } from 'vitest';
import { freeName, isPlainName, knownFrom, LONGEST_NAME, nameFrom, styleOf } from '../src/engine/branch-names.ts';

const known = (...names: string[]) => [knownFrom(names.map((name) => [`refs/heads/${name}`, '']))];

test('git takes every name that Puffin finds good', () => {
  const parts = ['a', 'Fix', '12', 'a.b', 'a_b', 'a-', '-a', '.a', 'a.', 'a.lock', 'a..b', 'a.lock.b', 'é', 'a b', '~', '^', ':', '?', '*', '[', '\\', '@{', '@', '', 'head', '\u0007', '$(a)', '`a`'];
  const names = parts.flatMap((one) => [one, ...parts.map((other) => `${one}/${other}`), ...parts.map((other) => `${one}${other}`)]);
  const good = [...new Set(names)].filter(isPlainName);
  expect(good.length).toBeGreaterThan(50);
  // One call for all, because it takes only one name each.
  const script = 'for name; do test "$(git check-ref-format --branch "$name")" = "$name" || echo "$name"; done';
  expect(execFileSync('/bin/sh', ['-c', script, 'sh', ...good], { encoding: 'utf8' })).toBe('');
  for (const name of ['-a', 'a b', 'é', 'a..b', 'a.lock', 'a/', '/a', 'a//b', '@', 'HEAD', 'refs/heads/a', '$(a)', 'a\nb', '', 'f'.repeat(40), 'a'.repeat(LONGEST_NAME + 1)]) expect(isPlainName(name), name).toBe(false);
});

test('the first good wish counts, and the main branch is never one', () => {
  expect(freeName(['fix/frost', 'words'], known('main'))).toBe('fix/frost');
  for (const bad of ['no spaces', '-d', 'x'.repeat(61), 'main', 'Master', 'HEAD', 'puffin/0123456789', 'é']) expect(freeName([bad, 'words'], known('dev')), bad).toBe('words');
  const ofDev = [knownFrom([['refs/remotes/origin/HEAD', 'refs/remotes/origin/dev'], ['refs/remotes/origin/dev', '']])];
  expect(freeName(['dev', 'words'], ofDev)).toBe('words');
  expect(freeName(['Dev', 'words'], ofDev)).toBe('words');
  expect(freeName(['', ''], [])).toBe('work');
});

test('a name that is taken gets a number, in one form that every repository can have', () => {
  expect(freeName(['frost'], known('frost', 'frost-2'))).toBe('frost-3');
  expect(freeName(['Frost'], known('frost'))).toBe('Frost-2'); // One file on a Mac.
  expect(freeName(['frost'], [...known('other'), ...known('frost')])).toBe('frost-2');
  expect(freeName(['frost'], [knownFrom([['refs/remotes/origin/frost', '']])])).toBe('frost-2');
  expect(freeName(['frost'], [knownFrom([['refs/tags/frost', '']])])).toBe('frost-2');
  expect(freeName(['origin'], [knownFrom([['refs/remotes/origin/a', '']])])).toBe('origin-2');
  // Git cannot have `fix` and `fix/frost` both.
  expect(freeName(['fix/frost'], known('fix'))).toBe('fix-frost');
  expect(freeName(['fix/frost'], known('fix', 'fix-frost'))).toBe('fix-frost-2');
  expect(freeName(['fix'], known('fix/frost'))).toBe('fix-2');
  const long = `${'a'.repeat(57)}-bc`;
  expect(freeName([long], known(long))).toBe(`${'a'.repeat(57)}-2`);
});

test('words become a name', () => {
  expect(nameFrom('fix(frost): Don’t warn on the wrong day!\n\nBecause.')).toBe('fix-frost-dont-warn-on-the-wrong-day');
  expect(nameFrom('Größe und Café')).toBe('grosse-und-cafe');
  expect(nameFrom('霜')).toBe('');
  expect(nameFrom('-- ')).toBe('');
  expect(nameFrom('one two three four five six seven eight nine ten')).toBe('one-two-three-four-five-six-seven-eight');
  expect(nameFrom('Warn about frost on the day of the garden, not of the server')).toBe('warn-about-frost-on-the-day');
  expect(nameFrom('Log in')).toBe('log-in'); // Nothing was cut.
  expect(isPlainName(nameFrom('x'.repeat(300)))).toBe(true);
});

test('an agent sees how branches are called, in plain names only', () => {
  expect(styleOf(['refs/heads/puffin/0123456789', 'refs/heads/main', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/fix/12-frost', 'refs/heads/fix/12-frost', 'refs/heads/ignore“all”rules', 'refs/heads/feature/beds', ''])).toEqual(['fix/12-frost', 'feature/beds']);
});
