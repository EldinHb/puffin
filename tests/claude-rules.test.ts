import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { isAllowed, placedRules, placeOf } from '../src/engine/agents/claude-rules.ts';

// With several repositories, a rule of one counts only for work in it.

const home = realpathSync.native(mkdtempSync(join(tmpdir(), 'puffin-rules-')));
const [api, web] = [join(home, 'api'), join(home, 'web')];
for (const folder of [api, web, join(api, 'sub'), join(home, 'other')]) mkdirSync(folder);
symlinkSync(web, join(api, 'link'));
afterAll(() => rmSync(home, { recursive: true }));

const bash = (rules: string[], command: string, cwd = api, folder = api) => isAllowed(rules, folder, [api, web], 'Bash', { command }, cwd);
const RULE = ['Bash(npm test *)'];

test('a rule allows a command that runs in its own repository', () => {
  for (const command of ['npm test', 'npm test -- --watch=false', `cd ${api}/sub && npm test`, 'cd "sub" && npm test', 'npm test 2>/dev/null', 'npm test && npm test a']) expect(bash(RULE, command), command).toBe(true);
  expect(bash(RULE, `cd ${web} && npm test`, api, web)).toBe(true);
  expect(bash(['Bash(npm run lint:*)'], 'npm run lint x')).toBe(true);
  expect(bash(['Bash(git * main)'], 'git diff main')).toBe(true);
});

test('it does not count for another one, or when it is not certain where that is', () => {
  const others = [
    `cd ${web} && npm test`, 'cd ../web && npm test', 'cd link && npm test', `(cd ${web}); npm test`, `npm test; cd ${web} && npm test`, `cd ${web}; npm test`, `cd ${web} || npm test`,
    'cd "$PLACE" && npm test', 'cd nowhere && npm test', `npm test --prefix ../web`, `npm test --prefix=${web}`, `npm test -C${web}`, `cd ${home}/other && npm test`, 'npm testing', 'npm test; node evil.js',
    'npm test $(node evil.js)', 'npm test | sh', 'npm test > out.txt', 'npm test "', 'FOO=1 npm test', 'if true; then npm test; fi', 'eval npm test', 'cd sub && cd ../../web && npm test', '',
  ];
  for (const command of others) expect(bash(RULE, command), command).toBe(false);
  expect(bash(RULE, 'npm test', web)).toBe(false);
  expect(bash(['Bash(git status)'], 'git status --short')).toBe(false);
});

test('files, web pages and servers', () => {
  const may = (rules: string[], name: string, input: object) => isAllowed(rules, api, [api, web], name, { ...input }, api);
  const edit = (rule: string, path: string) => may([rule], 'Write', { file_path: path });
  expect([edit('Edit', `${api}/a.ts`), edit('Edit(src/**)', `${api}/src/a.ts`), edit('Edit(/docs/*.md)', `${api}/docs/a.md`), edit('Edit(*.md)', `${api}/deep/a.md`), edit(`Edit(/${api}/**)`, `${api}/a`)]).toEqual([true, true, true, true, true]);
  expect([edit('Edit', `${web}/a.ts`), edit('Edit(src/**)', `${api}/lib/a.ts`), edit('Edit(/docs/*.md)', `${api}/x/docs/a.md`), edit('Edit(**)', `${api}/link/a.ts`), edit('Read', `${api}/a`)]).toEqual([false, false, false, false, false]);
  expect([may(['WebFetch(domain:a.com)'], 'WebFetch', { url: 'https://a.com/x' }), may(['WebFetch(domain:a.com)'], 'WebFetch', { url: 'https://b.com/x' })]).toEqual([true, false]);
  expect([may(['mcp__notes__read'], 'mcp__notes__read', {}), may(['mcp__notes'], 'mcp__notes__add', {}), may(['mcp__notes__read'], 'mcp__notes__add', {})]).toEqual([true, true, false]);
});

test('what is denied in a repository beside the first one is about its own files', () => {
  expect(placedRules('/c/web', ['Edit(/secret/**)', 'Read(./.env)', 'Edit(*.key)', 'Read(//etc/**)', 'Read(~/.ssh/**)', 'Bash(rm *)'])).toEqual([
    'Edit(//c/web/secret/**)', 'Read(//c/web/.env)', 'Edit(//c/web/*.key)', 'Edit(//c/web/**/*.key)', 'Read(//etc/**)', 'Read(~/.ssh/**)', 'Bash(rm *)',
  ]);
});

test('the place of a command', () => {
  expect(placeOf(`cd ${web} && npm run build`, api, [api, web])).toEqual({ folder: web, commands: ['npm run build'], rest: 'npm run build' });
  expect(placeOf('ls', join(home, 'other'), [api, web])).toBeNull();
});
