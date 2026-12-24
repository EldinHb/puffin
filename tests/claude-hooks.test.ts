import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { hookScripts, hooksIn } from '../src/engine/agents/claude-hooks.ts';
import { check } from '../src/engine/agents/claude-settings.ts';

// Which files of the project the hooks in Claude settings start.

let base: string;
let folder: string;
beforeEach(() => {
  base = realpathSync.native(mkdtempSync(join(tmpdir(), 'puffin hooks-'))); // With a space, as people have.
  folder = join(base, 'project');
  mkdirSync(folder);
  for (const name of ['hooks/x.sh', 'hooks/y.py', 'tools/run/index.js', 'src/app.ts', 'package.json', 'Makefile', 'x.js', 'node_modules/p/cli.js']) write(name);
  write('hooks/plain', 0o755);
});
afterEach(() => rmSync(base, { recursive: true }));

function write(name: string, mode = 0o644) {
  mkdirSync(dirname(join(folder, name)), { recursive: true });
  writeFileSync(join(folder, name), '', { mode });
}
const hook = (command: string, args?: string[]) => ({ Stop: [{ matcher: '*', hooks: [{ type: 'command', command, args }] }] });
const found = (command: string, args?: string[], env?: Record<string, string>) =>
  hookScripts(hook(command, args), folder, folder, env).map((path) => relative(folder, path)).sort();

test.each([
  ['"$CLAUDE_PROJECT_DIR"/hooks/x.sh', ['hooks/x.sh']],
  ['"$CLAUDE_PROJECT_DIR/hooks/x.sh" --now', ['hooks/x.sh']],
  ['${CLAUDE_PROJECT_DIR}/hooks/x.sh', ['hooks/x.sh']],
  ['bash "${CLAUDE_PROJECT_DIR:-.}/hooks/x.sh"', ['hooks/x.sh']],
  ['./hooks/x.sh', ['hooks/x.sh']],
  ['hooks/plain', ['hooks/plain']],
  ["'hooks/x.sh'", ['hooks/x.sh']],
  ['sh hooks/x.sh', ['hooks/x.sh']],
  ['bash -eu hooks/x.sh', ['hooks/x.sh']],
  ['bash < hooks/x.sh', ['hooks/x.sh']],
  ['cat hooks/x.sh | bash', ['hooks/x.sh']],
  ['. hooks/x.sh; source x.js', ['hooks/x.sh', 'x.js']],
  ['node x.js src/app.ts', ['x.js']],
  ['node --import=./hooks/x.sh -r ./x.js tools/run', ['hooks/x.sh', 'tools/run', 'tools/run.cjs', 'tools/run.js', 'tools/run.mjs', 'tools/run.ts', 'x.js']],
  ['deno run -A src/app.ts', ['src/app.ts']],
  ['npx tsx src/app.ts', ['src/app.ts']],
  ['uv run hooks/y.py', ['hooks/y.py']],
  ['python3 -m hooks.y', ['hooks/y.py']],
  ['env A=1 nohup sh hooks/x.sh >/dev/null 2>&1 &', ['hooks/x.sh']],
  ["sh -c 'cd hooks && ./x.sh'", ['hooks/x.sh', 'x.sh']],
  ['cd "$CLAUDE_PROJECT_DIR" && if [ -f hooks/x.sh ]; then ./hooks/x.sh; fi', ['hooks/x.sh']],
  ['D="$CLAUDE_PROJECT_DIR/hooks"; F=$D/x.sh; "$F"', ['hooks/x.sh']],
  ['$(git rev-parse --show-toplevel)/hooks/x.sh', ['hooks/x.sh']],
  ['"$(git rev-parse --show-toplevel)"/hooks/x.sh', ['hooks/x.sh']],
  ['$SOMEWHERE/hooks/x.sh', ['hooks/x.sh']],
  ['for f in hooks/*.sh; do sh "$f"; done', ['hooks', 'hooks/x.sh']],
  ['run-parts hooks', ['hooks']],
])('%s', (command, expected) => {
  expect(found(command)).toEqual(expected);
});

test.each(['npm run lint', 'make check', 'npx prettier --write src/app.ts', 'eslint .', 'jq -r .x package.json', 'echo done > src/app.ts', 'node -e "1" x.js', 'node_modules/p/cli.js', 'osascript -e "beep"', 'say done', ''])(
  'nothing is closed for: %s',
  (command) => expect(found(command)).toEqual([]),
);

test('a script without a shell, with a value from the settings', () => {
  expect(found('node', ['${CLAUDE_PROJECT_DIR}/x.js', 'src/app.ts'])).toEqual(['x.js']);
  expect(found('$TOOLS/x.sh', undefined, { TOOLS: join(folder, 'hooks') })).toEqual(['hooks/x.sh']);
});

test('a script that is not there yet: also the folder that would have to be made for it', () => {
  expect(found('hooks/new.sh')).toEqual(['hooks/new.sh']);
  expect(found('later/deep/new.sh')).toEqual(['later']);
  expect(found('new.sh')).toEqual([]); // Without a slash that is a program on the PATH.
  expect(found('sh new.sh')).toEqual(['new.sh']);
});

test('links: the link itself, each one on the way, and what it leads to', () => {
  symlinkSync('hooks/x.sh', join(folder, 'link.sh'));
  symlinkSync('hooks', join(folder, 'to-hooks'));
  symlinkSync(join(folder, 'later.sh'), join(base, 'outside.sh'));
  symlinkSync('circle', join(folder, 'circle'));
  expect(found('./link.sh')).toEqual(['hooks/x.sh', 'link.sh']);
  expect(found('sh to-hooks/x.sh')).toEqual(['hooks/x.sh', 'to-hooks']);
  expect(found(join(base, 'outside.sh').replaceAll(' ', '\\ '))).toEqual(['later.sh']);
  expect(found('./circle')).toEqual(['circle']);
});

test('all kept hooks of all settings count, and strange ones are no reason to fail', () => {
  const settings = (event: string, script: string) => JSON.stringify({ hooks: { [event]: [{ hooks: [{ type: 'command', command: script }] }] } });
  const { hooks } = check(settings('Notification', 'hooks/x.sh'), [settings('SessionStart', './x.js'), settings('PostToolUse', 'sh hooks/y.py'), settings('PreToolUse', 'src/app.ts')]);
  expect(hookScripts(hooks, folder, null).map((path) => relative(folder, path)).sort()).toEqual(['hooks/x.sh', 'hooks/y.py', 'x.js']); // PreToolUse never runs here.
  const strange = { Stop: [null, 1, {}, { hooks: [null, { type: 'command' }, { type: 'prompt', command: './x.js' }, { type: 'command', command: '"unclosed $(' }] }] };
  expect(hookScripts(strange, folder, null)).toEqual([]);
  expect(hookScripts({}, folder, null)).toEqual([]);
});

test('a hook runs in the project, wherever `claude` starts it', () => {
  const quoted = join(base, "it's a project");
  mkdirSync(quoted);
  const run = (command: string, args?: string[]) => {
    const [entry] = hooksIn(quoted, hook(command, args)).Stop as { matcher: string; hooks: { command: string; args?: string[] }[] }[];
    const one = entry!.hooks[0]!;
    expect(entry!.matcher).toBe('*');
    return execFileSync(one.args ? one.command : 'sh', one.args ?? ['-c', one.command], { cwd: base, encoding: 'utf8' });
  };
  const print = 'echo "$PWD|$CLAUDE_PROJECT_DIR|$1"';
  expect(run(`${print} # with a remark`)).toBe(`${quoted}|${quoted}|\n`);
  expect(run('sh', ['-c', print, 'x', '${CLAUDE_PROJECT_DIR}/a "b" $c'])).toBe(`${quoted}|${quoted}|${quoted}/a "b" $c\n`);
  const others = { Stop: [null, {}, { hooks: [null, { type: 'prompt', prompt: 'x' }, { type: 'command' }] }] };
  expect(hooksIn(quoted, others)).toEqual(others);
});
