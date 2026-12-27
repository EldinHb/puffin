import { globSync, readFileSync } from 'node:fs';
import { sep } from 'node:path';
import { expect, test } from 'vitest';

// What belongs to one system is in src/platform, so that another system needs a folder there and nothing else.

/** Words that only make sense on some systems, or that hide an assumption about them. */
const OF_A_SYSTEM = /process\.platform|\bplatform\(\)|navigator\.platform|getuid|process\.kill|detached:|\.ino\b|birthtime|chmod|\/bin\/|\/usr\/|\/dev\/null|\/Volumes|\/private\/|\bSIG(?:TERM|KILL|STOP|CONT|INT|HUP|QUIT|USR[12])\b|127\.0\.0\.1/g;

/**
 * What is still outside of it, by file. A number may only go down: move it to src/platform, and lower the number here.
 * A few stay for good, such as `/dev/null` in the guard, because that is about the text of a command.
 */
const STILL: Record<string, number> = {
  'src/app/browser/door.ts': 2,
  'src/app/browser/names.ts': 1,
  'src/app/browser/profile.ts': 2,
  'src/app/browser/test-names.ts': 1,
  'src/app/engine-link.ts': 1,
  'src/app/main.ts': 3,
  'src/app/panels/panel.ts': 1,
  'src/app/panels/panels.ts': 1,
  'src/engine/agents/agent-guard.ts': 1,
  'src/engine/agents/agent.ts': 1,
  'src/engine/agents/antigravity-rules.ts': 1,
  'src/engine/agents/antigravity.ts': 1,
  'src/engine/agents/claude-hooks.ts': 2,
  'src/engine/agents/claude-rules.ts': 1,
  'src/engine/agents/claude.ts': 3,
  'src/engine/agents/codex-commands.ts': 1,
  'src/engine/agents/codex.ts': 3,
  'src/engine/agents/fake.ts': 4,
  'src/engine/agents/hook-check.ts': 2,
  'src/engine/agents/program.ts': 1,
  'src/engine/agents/turn-server.ts': 9,
  'src/engine/clone.ts': 2,
  'src/engine/files.ts': 12,
  'src/engine/folder.ts': 1,
  'src/engine/from-before.ts': 9,
  'src/engine/git.ts': 5,
  'src/engine/kept.ts': 9,
  'src/engine/leftovers.ts': 14,
  'src/engine/main.ts': 1,
  'src/engine/own-repository.ts': 2,
  'src/engine/own-work.ts': 2,
  'src/engine/plugin-code.ts': 1,
  'src/engine/plugin-inside.ts': 2,
  'src/engine/plugins.ts': 1,
  'src/engine/programs.ts': 2,
  'src/engine/push.ts': 1,
  'src/engine/risks.ts': 2,
  'src/engine/scripted-copies.ts': 1,
  'src/engine/server.ts': 2,
  'src/engine/take.ts': 13,
  'src/engine/worktrees.ts': 1,
  'src/plugins/files/engine.ts': 6,
  'src/plugins/git/own.ts': 3,
  'src/plugins/glance.ts': 1,
  'src/plugins/terminal/engine.ts': 4,
  'src/ui/commands/prefix.ts': 1,
};

/** Comments do not count. The part before a line comment is not the `:` of an address. */
const code = (source: string) => source.replace(/\/\*\*?\s[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/ .*$/gm, '$1');
const countIn = (source: string) => code(source).match(OF_A_SYSTEM)?.length ?? 0;

test('what belongs to one system is only in src/platform, but for a list that gets shorter', () => {
  const files = globSync('src/**/*.{ts,tsx}').map((file) => file.split(sep).join('/')).filter((file) => !file.startsWith('src/platform/'));
  const counts = files.map((file) => [file, countIn(readFileSync(file, 'utf8'))] as const).filter(([, count]) => count > 0);
  expect(Object.fromEntries(counts), 'Higher: put it in src/platform. Lower: lower the number in STILL too.').toEqual(STILL);
});

test('only one file asks which system this is', () => {
  const asking = globSync('src/platform/**/*.ts').filter((file) => /process\.platform|\bplatform\(\)/.test(code(readFileSync(file, 'utf8'))));
  expect(asking.map((file) => file.split(sep).join('/'))).toEqual(['src/platform/index.ts']);
});

test('the count sees code and not comments', () => {
  expect(countIn(`const a = '/bin/sh'; // as /bin/sh\n/** Like /usr/bin. */\nprocess.kill(1, 'SIGTERM');`)).toBe(3);
  expect(countIn(`const url = 'http://127.0.0.1:80'; const every = 'src/**/*.ts'; run('/usr/bin/x');`)).toBe(2);
});
