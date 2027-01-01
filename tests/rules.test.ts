import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import type { Host } from '../src/plugin-api/index.ts';
import { SafeRules } from '../src/plugins/git/contract.ts';
import { globOf } from '../src/plugins/git/globs.ts';
import type { Facts } from '../src/plugins/git/pull-facts.ts';
import { filesRead, onlyBase, type Accounts, type ReadFile } from '../src/plugins/git/read-facts.ts';
import { hiddenIn, judge, kindOf, repairOf, runsIn, tryOut, type Known, type Look, type Tried } from '../src/plugins/git/rules.ts';
import { gitIn } from './git-in.ts';
import { write } from './worktree-client.ts';

// What is safe to approve, by the rules alone. Each case changes one thing in a pull request that is safe.

const AT = Date.parse('2026-12-20T12:00:00');
const DAY = 24 * 60 * 60_000;
const URL = 'https://github.com/garden/greenhouse/pull/38';
const rules = SafeRules.parse({});
const known: Known = { login: 'sam', approved: [{ login: 'Noor', at: AT - 10 * DAY, url: 'other' }] };
const facts: Facts = {
  repository: 'garden/greenhouse', number: 38, url: URL, title: 'Glass', author: { login: 'noor', isBot: false }, isMine: false, isDraft: false, createdAt: AT, updatedAt: AT, branch: 'glass', base: 'main', trunk: 'main', deletesBranch: false, head: 'c2', from: 'garden/greenhouse', lines: { added: 1, removed: 0 }, files: 1,
  review: 'asked', checks: 'passed', hasRun: true, checkCounts: { passed: 0, running: 0, failed: 0 }, needsReview: false, failedChecks: '', openThreads: 0, hasMoreThreads: false, asked: ['sam'], asksYou: true, yours: null, verdicts: [], hasMoreVerdicts: false, mergesItself: false, auto: null,
};
const file = (path: string, more: Partial<ReadFile> = {}): ReadFile => ({ path, oldPath: path, mode: '100644', oldMode: '100644', added: 5, removed: 1, isInLfs: false, sign: null, ...more });
const accounts: Accounts = { commits: [{ commit: 'c1', author: 'noor', committer: 'noor', isSigned: false }, { commit: 'c2', author: 'noor', committer: 'web-flow', isSigned: true }], hasMore: false, pushes: [{ commit: 'c2', by: 'noor', at: AT }] };
const safe: Look = { commit: 'c2', at: AT, said: { isClean: true, comments: 0 }, files: [file('docs/glass.md')], accounts, facts, settledAt: AT, hasActed: false, you: null };
const of = (more: Partial<Look>, by: Partial<SafeRules> = {}) => judge({ ...safe, ...more }, { ...rules, ...by }, known);
const files = (...some: (string | ReadFile)[]): Partial<Look> => ({ files: some.map((one) => (typeof one === 'string' ? file(one) : one)) });
const github = (more: Partial<Facts>): Partial<Look> => ({ facts: { ...facts, ...more } });
const commit = (more: Partial<Accounts['commits'][number]>): Partial<Look> => ({ accounts: { ...accounts, commits: [accounts.commits[0]!, { ...accounts.commits[1]!, ...more }] } });

test('one for which all rules hold', () => {
  expect(of({})).toEqual([]);
  expect(of(files('locales/nl.json', 'README.md'))).toEqual([]);
  expect(of(files('tests/a.test.ts', 'docs/a.md'), { kinds: ['docs', 'texts', 'tests'] })).toEqual([]);
  expect(of({ facts: { ...facts, author: { login: 'tom', isBot: false } } }, { people: ['Tom', 'noor'] })).toEqual([]);
});

test.each<[string, Partial<Look>, string, (string | null)?, Partial<SafeRules>?]>([
  ['the agent is busy', { said: null }, 'read'],
  ['the agent has a comment', { said: { isClean: false, comments: 1 } }, 'read'],
  ['the agent does not say that it is fine', { said: { isClean: false, comments: 0 } }, 'read'],
  ['too many files', { files: null }, 'read'],
  ['no file', { files: [] }, 'read'],
  ['a workflow', files('.github/workflows/a.md'), 'places', '.github/workflows/a.md'],
  ['a hook', files('.husky/README.md'), 'places'],
  ['a list of packages', files('docs/package.json'), 'places', 'docs/package.json', { kinds: ['docs', 'code'] }],
  ['a list of packages of Python', files('requirements-dev.txt'), 'places', 'requirements-dev.txt', { kinds: ['docs', 'code'] }],
  ['an install script', files('install.sh'), 'places', 'install.sh', { kinds: ['docs', 'code'] }],
  ['instructions for agents', files('docs/AGENTS.md'), 'places', 'docs/AGENTS.md'],
  ['a skill', files('tools/x/SKILL.md'), 'places'],
  ['a file for keys', files('docs/server.pem'), 'places'],
  ['a file that was a workflow', files(file('docs/a.md', { oldPath: '.github/workflows/a.yml' })), 'places', '.github/workflows/a.yml'],
  ['a link', files(file('docs/a.md', { mode: '120000' })), 'hides', 'docs/a.md'],
  ['a submodule', files(file('docs/a.md', { mode: '160000' })), 'hides'],
  ['a file that can be run now', files(file('docs/a.md', { mode: '100755' })), 'hides'],
  ['a file in LFS', files(file('docs/a.md', { isInLfs: true })), 'hides'],
  ['no text', files(file('docs/a.md', { added: null, removed: null })), 'hides'],
  ['characters that nobody sees', files(file('docs/a.md', { sign: 'unseen' })), 'hides'],
  ['a name that turns around', files('docs/a\u202Edm.md'), 'hides'],
  ['a page that runs something', files(file('docs/a.md', { sign: 'runs' })), 'kinds'],
  ['a file that Puffin did not look through', files(file('docs/a.md', { sign: 'unread' })), 'hides'],
  ['what GitHub said of another commit', github({ head: 'c3' }), 'open', null],
  ['a draft', github({ isDraft: true }), 'open', null],
  ['an open comment', github({ openThreads: 1 }), 'open'],
  ['more threads than Puffin reads', github({ hasMoreThreads: true }), 'open'],
  ['somebody asked for changes', github({ verdicts: [{ login: 'tom', isBot: false, isYes: false, canWrite: true, commit: 'c1', at: 0 }] }), 'open', 'tom'],
  ['more reviews than Puffin reads', github({ hasMoreVerdicts: true }), 'open'],
  ['a failed check', github({ checks: 'failed' }), 'checks'],
  ['checks that run', github({ checks: 'running' }), 'checks'],
  ['no check', github({ checks: 'none' }), 'checks'],
  ['checks that were all skipped', github({ hasRun: false }), 'checks'],
  ['another target', github({ base: 'release' }), 'target'],
  ['a default branch that GitHub does not say', github({ trunk: null }), 'target'],
  ['one that merges itself', github({ mergesItself: true }), 'target'],
  ['code', files('docs/a.md', 'src/a.ts'), 'kinds', 'src/a.ts'],
  ['a document that was code', files(file('docs/a.md', { oldPath: 'src/a.ts' })), 'kinds', 'src/a.ts'],
  ['a list for a program', files('CMakeLists.txt'), 'kinds'],
  ['tests with code', files('tests/a.test.ts', 'src/a.ts'), 'kinds', 'src/a.ts', { kinds: ['tests', 'code'] }],
  ['many lines', files(file('docs/a.md', { added: 60, removed: 41 })), 'lines'],
  ['somebody unknown', github({ author: { login: 'tom', isBot: false } }), 'people', 'tom'],
  ['somebody who is taken out of the list', {}, 'people', 'noor', { people: ['tom'] }],
  ['a commit of somebody else', commit({ author: 'tom' }), 'people', 'tom'],
  ['a commit without an account', commit({ author: null }), 'people', null],
  ['a commit that only says it is from the website', commit({ isSigned: false }), 'people', 'web-flow'],
  ['a push of somebody else', { accounts: { ...accounts, pushes: [{ commit: 'c2', by: 'tom', at: AT }] } }, 'people', 'tom'],
  ['a push that GitHub does not show', { accounts: { ...accounts, pushes: null } }, 'people'],
  ['a push of an older commit', { accounts: { ...accounts, pushes: [{ commit: 'c1', by: 'noor', at: AT }] } }, 'people'],
  ['no accounts at all', { accounts: null }, 'people'],
  ['more commits than Puffin reads', { accounts: { ...accounts, hasMore: true } }, 'people'],
  ['a folder that is barred', files('docs/Setup/a.md'), 'paths', 'docs/Setup/a.md', { paths: ['docs/setup/**'] }],
])('one thing is enough to stop it: %s', (_, more, rule, about, by = {}) => {
  const [first, ...rest] = of(more, by);
  expect(first).toMatchObject({ rule, ...(about !== undefined && { about }) });
  // `rest` can only have the same matter from another side.
  expect(rest.map((one) => one.rule).filter((one) => !['kinds', 'hides', 'lines'].includes(one))).toEqual([]);
});

test('whom the user approved counts for 90 days, and not by this pull request itself', () => {
  expect(of({ at: AT + 79 * DAY })).toEqual([]);
  expect(of({ at: AT + 81 * DAY })).toMatchObject([{ rule: 'people' }]);
  expect(of({ at: AT - 11 * DAY })).toMatchObject([{ rule: 'people' }]);
  expect(judge(safe, rules, { login: 'sam', approved: [{ login: 'noor', at: AT - 1, url: URL }] })).toMatchObject([{ rule: 'people' }]);
});

test.each<[string, string]>([
  ['docs/a.md', 'docs'], ['LICENSE', 'docs'], ['docs/a.txt', 'docs'], ['a.txt', 'code'], ['docs/page.mdx', 'code'], ['docs/a.js', 'code'], ['docs/logo.svg', 'code'], ['docs/conf.py', 'code'], ['docs/build.sh', 'code'], ['docs/a.Rmd', 'code'], ['docs/a.qmd', 'code'], ['docs/a.md.erb', 'code'], ['docs/_layouts/a.html', 'code'], ['docs/a.ipynb', 'code'],
  ['src/i18n/nl/app.json', 'texts'], ['po/nl.po', 'texts'], ['lang/nl.php', 'code'], ['src/a.spec.ts', 'tests'], ['test/readme.md', 'tests'], ['pkg/a_test.go', 'tests'], ['src/a.scss', 'styles'], ['src/latest.ts', 'code'], ['Dockerfile', 'code'],
])('%s is of the kind %s', (path, kind) => expect(kindOf(path)).toBe(kind));

test.each<[string, Parameters<typeof runsIn>[1], boolean]>([
  ['Press the button, and import the file from the menu.', 'docs', false], ['See <https://example.com/a.b> or `a < b`.', 'docs', false], ['<br> and <img src="a.png">', 'docs', false], ['Write to <mailto:noor@example.com>', 'docs', false], ['<https://example.com :a=go()>', 'docs', true],
  ['```ts', 'docs', false], ['.. note:: Look here', 'docs', false], ['The {name} of the bed', 'docs', false], ['| a | b |', 'docs', false], ['export the list as a file', 'docs', false],
  ['<script setup>', 'docs', true], ['import Pump from "./pump"', 'docs', true], ['export const a = 1', 'docs', true], ['<Pump speed="2" />', 'docs', true], ['Total: {process.env.TOKEN}', 'docs', true],
  ['{{ site.time }}', 'docs', true], ['{% include a.html %}', 'docs', true], ['```{python}', 'docs', true], ['.. literalinclude:: ../secrets', 'docs', true], ['.. program-output:: ls', 'docs', true], ['.. |a| replace:: b', 'docs', true],
  ['include::../a.txt[]', 'docs', true], ['--8<-- "a.md"', 'docs', true], ['<img src=x onerror=alert(1)>', 'docs', true], ['[a](javascript:go)', 'docs', true],
  ['Hello {{name}}, you have {count, plural, one {# bed} other {# beds}}', 'texts', false], ['"a": "<b>Hello</b>"', 'texts', false], ['"a": "<script>go()</script>"', 'texts', true], ['"a": "<a onclick=go()>"', 'texts', true],
  ['<script>', 'code', false],
])('%s in %s runs when a website is made of it: %s', (line, kind, runs) => expect(runsIn(line, kind)).toBe(runs));

test.each<[string, string, Parameters<typeof hiddenIn>[1], string | null]>([
  ['plain', '\tconst a = "één";\r', 'code', null],
  ['emoji', 'Done ✅ 👩‍💻 👍🏽 ❤️ 1️⃣', 'docs', null],
  ['a turned line', 'a \u202Eb', 'texts', 'unseen'],
  ['a zero width space', 'a\u200Bb', 'docs', 'unseen'],
  ['what Persian needs, in a translation', 'می\u200Cخواهم', 'texts', null],
  ['the same in code', 'می\u200Cخواهم', 'code', 'unseen'],
  ['a hard space in code', 'a\u00A0b', 'code', 'unseen'],
  ['a tag character', 'a\u{E0041}', 'texts', 'unseen'],
  ['a filler', 'a\u3164', 'code', 'unseen'],
  ['a Cyrillic letter in a word', 'const p\u0430ssword', 'code', 'mixed'],
  ['two alphabets beside each other', '"Привет", hello', 'code', null],
  ['mixed in a document', 'p\u0430ssword', 'docs', null],
])('characters: %s', (_, line, kind, sign) => expect(hiddenIn(line, kind)).toBe(sign));

test.each<[string, string, boolean]>([
  ['billing/**', 'billing/a/b.ts', true], ['billing', 'Billing/a.ts', true], ['billing', 'src/billing/a.ts', false], ['/billing/', 'billing/a.ts', true], ['**/*.sql', 'a/b/c.sql', true], ['**/*.sql', 'c.sql', true], ['*.sql', 'a/c.sql', false], ['docs/(a)+.md', 'docs/(a)+.md', true], ['docs/a.md', 'docs/a-md', false],
])('the path %s and the file %s: %s', (path, name, is) => expect(globOf(path).test(name)).toBe(is));

test.each<[string[], string | null]>([
  [['docs/setup/a.md'], 'docs/setup/**'], [['docs/setup/a.md', 'docs/setup/b/c.md'], 'docs/setup/**'], [['docs/a.md', 'docs/setup/b.md'], 'docs/**'], [['a.md'], 'a.md'], [['a.md', 'docs/b.md'], null], [[], null],
])('what to leave out for %j: %s', (paths, repair) => {
  expect(repairOf(paths.map((path) => file(path)))).toBe(repair);
  // It must do what it says.
  if (repair) expect(paths.every((path) => globOf(repair).test(path))).toBe(true);
});

describe('on the past', () => {
  const tried = (number: number, ...looks: Partial<Look>[]): Tried => ({ url: String(number), repositoryId: 'r', number, title: '', author: facts.author, state: 'open', isAsked: false, looks: looks.map((look) => ({ ...safe, ...look })) });
  const is = (all: Tried[], by: Partial<SafeRules> = {}) => Object.fromEntries([...tryOut(all, { ...rules, ...by }, known)].map(([url, one]) => [url, one.stops[0]?.rule ?? one.is]));

  test('what the user did counts for the commit that Puffin would have approved', () => {
    expect(is([tried(1, { you: 'approved' }), tried(2, { you: 'changes-asked' }), tried(3, {}), tried(4, { you: 'approved', said: { isClean: false, comments: 2 } })])).toEqual({ 1: 'agreed', 2: 'missed', 3: 'alone', 4: 'read' });
    expect(is([tried(1, { you: 'changes-asked' }, { you: 'approved', at: AT + 1, settledAt: AT + 1 }), tried(2, { you: 'changes-asked', files: null }, { you: 'approved' })])).toEqual({ 1: 'missed', 2: 'agreed' });
  });

  test('another rule counts at once', () => {
    const all = [tried(1, { you: 'changes-asked', files: [file('docs/setup/a.md')] }), tried(2, { files: [file('src/a.ts')] })];
    expect(is(all)).toEqual({ 1: 'missed', 2: 'kinds' });
    expect(is(all, { paths: ['docs/setup/**'], kinds: ['docs', 'code'] })).toEqual({ 1: 'paths', 2: 'alone' });
  });

  test('not more in a day than the rules allow, in the order in which they could be approved', () => {
    const at = (time: number) => ({ at: AT - DAY, settledAt: time });
    expect(is([tried(1, at(AT + 2)), tried(2, at(AT)), tried(3, at(AT + 1)), tried(4, at(AT + DAY))], { perDay: 2 })).toEqual({ 1: 'day', 2: 'alone', 3: 'alone', 4: 'alone' });
  });
});

test('what git says of each file, by the lines that came in', async () => {
  const top = mkdtempSync(join(tmpdir(), 'puffin-rules-'));
  try {
    gitIn(top, 'init', '-q');
    write('a.ts', 'const p\u0430ss = 1;\n', top);
    write('gone.md', 'x\u200B\n', top);
    write('link.md', 'x\n', top);
    write('old "name".md', 'one\ntwo\nthree\nfour\n', top);
    gitIn(top, 'add', '.');
    gitIn(top, 'commit', '-qm', 'one');
    write('a.ts', 'const p\u0430ss = 1;\n++ b/fine.md\n', top);
    gitIn(top, 'rm', '-q', 'gone.md', 'link.md');
    symlinkSync('a.ts', join(top, 'link.md'));
    gitIn(top, 'mv', 'old "name".md', 'zoë.md');
    write('zoë.md', 'one\ntwo\nthree\nfour\nfi\u202Eve\n', top);
    write('key.md', 'token: ghp_0123456789abcdefghijABCDEFGHIJ012345\n', top);
    write('mixed.ts', 'const p\u0430ss = 1;\n', top);
    write('env.md', 'the one: hunter2hunter2\n', top);
    write('page.md', '# A page\n\n<script setup>\n', top);
    gitIn(top, 'add', '.');
    gitIn(top, 'commit', '-qm', 'two');
    const host = { git: async (folder: string, args: string[]) => Promise.resolve(gitIn(folder, ...args)), env: () => Promise.resolve({ MY_TOKEN: 'hunter2hunter2' }) } as unknown as Host;
    const signs = async () => Object.fromEntries((await filesRead(host, top, 'HEAD~1', 'HEAD'))!.map(({ path, sign }) => [path, sign]));
    expect(await signs()).toEqual({ 'a.ts': null, 'gone.md': null, 'link.md': null, 'zoë.md': 'unseen', 'key.md': 'key', 'mixed.ts': 'mixed', 'env.md': 'key', 'page.md': 'runs' });
    write('long.md', 'x\n'.repeat(1001), top);
    gitIn(top, 'add', '.');
    gitIn(top, 'commit', '-qm', 'three', '--amend');
    expect(new Set(Object.values(await signs()))).toEqual(new Set(['unread']));
  } finally {
    rmSync(top, { recursive: true });
  }
});

test('when a branch and the trunk have merged each other, it is not said what a merge brings', async () => {
  const top = mkdtempSync(join(tmpdir(), 'puffin-bases-'));
  try {
    const git = (...args: string[]) => gitIn(top, ...args);
    const commit = (name: string) => { write(`${name}.md`, `${name}\n`, top); git('add', '.'); git('commit', '-qm', name); return git('rev-parse', 'HEAD'); };
    const at = (one: string, other: string) => onlyBase((...args) => Promise.resolve(git(...args)), one, other);
    git('init', '-qb', 'main');
    const start = commit('one');
    git('switch', '-qc', 'work');
    const work = commit('two');
    git('switch', '-q', 'main');
    const main = commit('three');
    expect(await at('main', 'work')).toBe(start);
    git('merge', '-q', '--no-edit', work);
    git('switch', '-q', 'work');
    git('merge', '-q', '--no-edit', main);
    expect(await at('main', 'work')).toBeNull();
  } finally {
    rmSync(top, { recursive: true });
  }
});
