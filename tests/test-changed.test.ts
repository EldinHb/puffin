import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { leftOut, SLOW } from './slow.ts';
import { appArgs, appRuns } from '../scripts/app-runs.ts';
import { APP_MAP, changes, forApp, forVitest } from '../scripts/changed.ts';

const edited = (...paths: string[]) => paths.map((path) => ({ path, isGone: false }));

test('what changed is all that differs from where the branch left main', () => {
  const folder = mkdtempSync(join(tmpdir(), 'puffin-changed-'));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=a', '-c', 'user.email=a@a', ...args], { cwd: folder, stdio: 'ignore' });
  const write = (name: string, text = name) => writeFileSync(join(folder, name), text);
  git('init', '-q', '-b', 'main');
  for (const name of ['kept', 'staged', 'unstaged', 'removed', 'moved']) write(name);
  git('add', '.');
  git('commit', '-qm', 'start');
  git('checkout', '-qb', 'work');
  write('committed');
  git('add', '.');
  git('commit', '-qm', 'work');
  write('staged', 'other');
  git('add', 'staged');
  write('unstaged', 'other');
  write('new');
  git('rm', '-q', 'removed');
  git('mv', 'moved', 'there');
  // What main got later is not a change of this branch.
  git('stash', '-u', '-q');
  git('checkout', '-q', 'main');
  write('later');
  git('add', '.');
  git('commit', '-qm', 'later');
  git('checkout', '-q', 'work');
  git('stash', 'pop', '-q', '--index');
  expect(changes(folder)!.map(({ path, isGone }) => `${isGone ? '-' : ''}${path}`).sort()).toEqual(['-moved', '-removed', 'committed', 'new', 'staged', 'there', 'unstaged']);
  git('branch', '-qD', 'main');
  expect(changes(folder)).toBeNull();
  rmSync(folder, { recursive: true, force: true });
});

test('vitest gets the changed code, and everything when that could miss a test', () => {
  expect(forVitest(edited('src/engine/git.ts', 'tests/take.test.ts', 'src/ui/shell/Window.tsx'))).toEqual({ only: ['src/engine/git.ts', 'tests/take.test.ts', 'src/ui/shell/Window.tsx'] });
  expect(forVitest(edited('docs/development.md', 'AGENTS.md', 'tests/app/git.spec.ts', 'tests/packaged/packaged.spec.ts', 'src/ui/styles/base.css'))).toEqual({ only: [] });
  for (const path of ['package.json', 'package-lock.json', 'vitest.config.ts', 'tsconfig.base.json', 'tests/no-posting.ts', 'tests/fixtures/page.pdf', 'tests/databases/v10.sql', 'src/plugins/ledger/plugin.json', 'something-new']) {
    expect(forVitest(edited('src/engine/git.ts', path)), path).toHaveProperty('all');
  }
  expect(forVitest([{ path: 'src/engine/git.ts', isGone: true }])).toHaveProperty('all');
});

test('the app runs the specs of a folder that the map knows, and all of them for any other code', () => {
  expect(forApp(edited('docs/development.md', 'tests/take.test.ts', 'vitest.config.ts', 'playwright.packaged.config.ts', 'tests/packaged/packaged.spec.ts'))).toEqual({ only: [] });
  expect(forApp(edited('tests/app/git.spec.ts'))).toEqual({ only: ['git'] });
  const some = forApp(edited('src/ui/studio/studio.ts'));
  expect(some).toHaveProperty('only', expect.arrayContaining(['studio', 'studio-window', 'window']));
  for (const path of ['src/engine/git.ts', 'src/ui/shell/Window.tsx', 'tests/app/driver.ts', 'package.json', 'src/plugins/git/engine.ts']) {
    expect(forApp(edited('src/ui/studio/studio.ts', path)), path).toHaveProperty('all');
  }
});

test('a spec that changed, and the specs of a known folder, run also when other code leaves it unknown', () => {
  const some = forApp(edited('tests/app/plugin-ask.spec.ts', 'src/engine/plugin-asks.ts', 'src/ui/studio/studio.ts', 'tests/app/git.spec.ts'));
  expect(some).toHaveProperty('all');
  expect('all' in some && some.also).toEqual(expect.arrayContaining(['git', 'plugin-ask', 'studio', 'studio-window']));
  expect(forApp(edited('src/ui/plugins/outside/AskQuestion.tsx'))).toHaveProperty('only', expect.arrayContaining(['hostile-ask', 'plugin-ask']));
});

test('the map names only specs and folders that are there', () => {
  const specs = readdirSync('tests/app').flatMap((name) => (name.endsWith('.spec.ts') ? [name.slice(0, -'.spec.ts'.length)] : []));
  const named = forApp(edited(...['app/browser', 'app/panels', 'plugins/terminal', 'plugins/search', 'plugins/schedules', 'ui/studio', 'web', 'ui/remote'].map((folder) => `src/${folder}/x.ts`)));
  expect('only' in named && named.only.filter((name) => !specs.includes(name))).toEqual([]);
  expect(APP_MAP).toHaveLength(8);
  for (const folder of ['app/browser', 'app/panels', 'plugins/terminal', 'plugins/search', 'plugins/schedules', 'ui/studio', 'ui/plugins/outside', 'plugins/browser', 'web', 'ui/remote']) expect(existsSync(`src/${folder}`), folder).toBe(true);
});

test('each spec that is named runs in the project that has it', () => {
  // As Playwright itself sees it. `--list` runs nothing.
  const found = (args: string[]) => execFileSync('npx', ['playwright', ...args, '--list'], { encoding: 'utf8' });
  const [app, speed, ...more] = appRuns(['git', 'speed']);
  expect(more).toEqual([]);
  expect(found(app!)).toMatch(/\bgit\.spec\.ts/);
  expect(found(app!)).not.toContain('speed.spec.ts');
  expect(found(speed!)).toContain('speed.spec.ts');
  expect(found(speed!)).not.toMatch(/\bgit\.spec\.ts/);
  expect(appRuns(['speed'])).toEqual([speed]);
  expect(appArgs(['git', '-g', 'typing', '--repeat-each', '3', '--headed', 'speed'])).toEqual({ names: ['git', 'speed'], rest: ['-g', 'typing', '--repeat-each', '3', '--headed'] });
});

test('the slow files run only when they are named, or in the whole', () => {
  // Not `undefined`, which takes `PUFFIN_TESTS`, and `test:changed` sets that.
  const isIn = (name: string, ...args: string[]) => !leftOut(args, '').includes(`tests/${name}.test.ts`);
  for (const args of [['run'], ['run', 'tests'], ['run', 'tests/'], ['run', '-t', 'watch'], ['run', 'tests/take.test.ts']]) expect(leftOut(args, ''), args.join(' ')).toHaveLength(SLOW.length * 2);
  expect(isIn('watch-again', 'run', 'tests/watch')).toBe(true);
  expect(isIn('watch-again', 'run', 'tests/watch.test.ts')).toBe(false);
  for (const arg of ['tests/watch.test.ts', 'tests/watch-2.test.ts', 'watch', `${process.cwd()}/tests/watch.test.ts`]) expect(isIn('watch', 'run', arg), arg).toBe(true);
  expect(leftOut(['tests/watch.test.ts'], 'quick')).toHaveLength(SLOW.length * 2);
  expect(leftOut(['run'], 'whole')).toEqual([]);
  expect(SLOW.filter((name) => !existsSync(`tests/${name}.test.ts`) && !['several-crash', 'several-fault'].includes(name))).toEqual([]);
});

test('an agent does not start all tests by accident', () => {
  for (const script of ['test-whole', 'test-app']) {
    const { status, stderr } = spawnSync(process.execPath, ['--experimental-strip-types', `scripts/${script}.ts`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    expect([status, stderr], script).toEqual([1, expect.stringContaining('only for when the user asks')]);
  }
});
